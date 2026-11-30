"""
gateway/auth/security.py — JWT Session Management, CSRF State & Rate Limiting
=============================================================================

Handles signing and verification of session JWTs, rate-limiting auth endpoints,
CSRF state validation, and secure cookie lifecycle.
"""

from __future__ import annotations

import secrets
import time
from collections import defaultdict
from datetime import datetime, timezone, timedelta
from typing import Optional, Any

from fastapi import Request, Response, HTTPException
from jose import jwt, JWTError

from gateway.auth.config import (
    get_auth_secret_key,
    LLMGUARD_COOKIE_NAME,
    LLMGUARD_STATE_COOKIE,
    SESSION_MAX_AGE_SECONDS,
    STATE_MAX_AGE_SECONDS,
)
from gateway.auth.models import User

ALGORITHM = "HS256"


# ── JWT Session Tokens ──────────────────────────────────────────

def create_session_token(user: User) -> str:
    """Create a signed JWT session token valid for SESSION_MAX_AGE_SECONDS."""
    now = datetime.now(timezone.utc)
    expire = now + timedelta(seconds=SESSION_MAX_AGE_SECONDS)
    payload = {
        "sub": user.id,
        "email": user.email,
        "name": user.name,
        "picture": user.picture,
        "iat": int(now.timestamp()),
        "exp": int(expire.timestamp()),
    }
    return jwt.encode(payload, get_auth_secret_key(), algorithm=ALGORITHM)


def decode_session_token(token: str) -> Optional[dict[str, Any]]:
    """Decode and verify a signed JWT session token."""
    try:
        payload = jwt.decode(token, get_auth_secret_key(), algorithms=[ALGORITHM])
        return payload
    except JWTError:
        return None


# ── Cookie Helpers ─────────────────────────────────────────────

def is_request_localhost(request: Optional[Request]) -> bool:
    """Return True if request is from localhost / 127.0.0.1 / testserver or plain http."""
    if not request:
        return True
    host = request.headers.get("host", "").split(":")[0].lower()
    if host in ("localhost", "127.0.0.1", "testserver", "testserver.local", ""):
        return True
    try:
        if request.url.scheme == "http":
            return True
    except Exception:
        pass
    return False


def set_session_cookie(response: Response, token: str, request: Optional[Request] = None) -> None:
    """Set an httpOnly, SameSite=Lax session cookie (Secure when not localhost)."""
    secure = not is_request_localhost(request)
    response.set_cookie(
        key=LLMGUARD_COOKIE_NAME,
        value=token,
        max_age=SESSION_MAX_AGE_SECONDS,
        httponly=True,
        samesite="lax",
        secure=secure,
        path="/",
    )


def delete_session_cookie(response: Response) -> None:
    """Clear the session cookie."""
    response.delete_cookie(
        key=LLMGUARD_COOKIE_NAME,
        httponly=True,
        samesite="lax",
        path="/",
    )


def set_state_cookie(response: Response, state: str, request: Optional[Request] = None) -> None:
    """Store the OAuth CSRF state in an httpOnly short-lived cookie."""
    secure = not is_request_localhost(request)
    response.set_cookie(
        key=LLMGUARD_STATE_COOKIE,
        value=state,
        max_age=STATE_MAX_AGE_SECONDS,
        httponly=True,
        samesite="lax",
        secure=secure,
        path="/",
    )


def delete_state_cookie(response: Response) -> None:
    """Clear the OAuth CSRF state cookie."""
    response.delete_cookie(
        key=LLMGUARD_STATE_COOKIE,
        httponly=True,
        samesite="lax",
        path="/",
    )


# ── CSRF State Management ──────────────────────────────────────

def generate_oauth_state() -> str:
    """Generate a cryptographically secure random state parameter."""
    return secrets.token_urlsafe(32)


def verify_oauth_state(received_state: str, stored_state: Optional[str]) -> bool:
    """Verify that the state returned by OAuth matches the state in the cookie."""
    if not received_state or not stored_state:
        return False
    return secrets.compare_digest(received_state, stored_state)


# ── Rate Limiter ───────────────────────────────────────────────

class AuthRateLimiter:
    """
    In-memory sliding-window rate limiter for /auth/* endpoints.
    Limits requests to max_requests per window_seconds per client IP.
    """

    def __init__(self, max_requests: int = 30, window_seconds: int = 60):
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._requests: dict[str, list[float]] = defaultdict(list)

    def check(self, request: Request) -> None:
        """Raise 429 if rate limit is exceeded for client IP."""
        client_ip = request.client.host if request.client else "unknown"
        now = time.time()
        window_start = now - self.window_seconds

        timestamps = [t for t in self._requests[client_ip] if t > window_start]
        timestamps.append(now)
        self._requests[client_ip] = timestamps

        if len(timestamps) > self.max_requests:
            raise HTTPException(
                status_code=429,
                detail="Too many authentication attempts. Please try again later.",
            )


auth_rate_limiter = AuthRateLimiter(max_requests=30, window_seconds=60)


# ── Audit Event Helper ─────────────────────────────────────────

def log_auth_audit_event(
    request: Request,
    event_type: str,
    session_id: str = "auth-session",
    data: Optional[dict[str, Any]] = None,
) -> None:
    """
    Safely record auth events (login, logout, denied) through the existing
    AuditLogger's public interface, without modifying audit internals.
    """
    try:
        audit_logger = getattr(request.app.state, "audit_logger", None)
        if audit_logger and hasattr(audit_logger, "log_event"):
            payload = data or {}
            # Ensure none of the forbidden keys are passed
            safe_payload = {k: v for k, v in payload.items() if k not in audit_logger.FORBIDDEN_KEYS}
            audit_logger.log_event(
                event_type=event_type,
                session_id=session_id,
                data=safe_payload,
            )
    except Exception:
        # Audit logging failure must never crash the authentication flow
        pass
