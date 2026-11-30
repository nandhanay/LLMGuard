"""
gateway/auth/deps.py — FastAPI Authentication & Document Ownership Dependencies
=================================================================================

Provides `require_user` dependency and document ownership verification.
When LLMGUARD_AUTH_ENABLED is disabled (0), all checks pass with an anonymous dev user.
"""

from __future__ import annotations

from typing import Optional
from fastapi import Request, HTTPException, Depends

from gateway.auth.config import is_auth_enabled, LLMGUARD_COOKIE_NAME
from gateway.auth.models import User
from gateway.auth.security import decode_session_token, log_auth_audit_event
from gateway.auth.store import user_store, doc_ownership_store

DEV_USER = User(
    id="dev",
    email="dev@localhost",
    name="Dev User",
    picture=None,
    created_at="2026-01-01T00:00:00Z",
    last_login="2026-01-01T00:00:00Z",
)


async def get_current_user_optional(request: Request) -> Optional[User]:
    """Retrieve the current user from the session cookie, or None if missing/invalid."""
    token = request.cookies.get(LLMGUARD_COOKIE_NAME)
    if not token:
        return None

    payload = decode_session_token(token)
    if not payload or "sub" not in payload:
        return None

    # Load from persistent store or rebuild from valid token claims
    user_id = payload["sub"]
    stored_user = user_store.get_user_by_id(user_id)
    if stored_user:
        return stored_user

    return User(
        id=user_id,
        email=payload.get("email", ""),
        name=payload.get("name"),
        picture=payload.get("picture"),
    )


async def require_user(request: Request) -> User:
    """
    FastAPI dependency: require an authenticated user session.
    When LLMGUARD_AUTH_ENABLED=0, returns the fixed anonymous DEV_USER.
    When LLMGUARD_AUTH_ENABLED=1, raises 401 if unauthenticated.
    """
    if not is_auth_enabled():
        return DEV_USER

    user = await get_current_user_optional(request)
    if not user:
        log_auth_audit_event(
            request=request,
            event_type="auth_denied",
            data={"reason": "unauthorized", "path": request.url.path},
        )
        raise HTTPException(status_code=401, detail="Authentication required")

    return user


def verify_doc_owner(doc_id: str, user: User, request: Optional[Request] = None) -> None:
    """
    Verify that the given user owns doc_id.
    Raises 403 Forbidden if owned by another user.
    Always passes when auth is disabled.
    """
    if not is_auth_enabled():
        return

    if not doc_ownership_store.is_owner(doc_id=doc_id, user_id=user.id):
        if request:
            log_auth_audit_event(
                request=request,
                event_type="auth_denied",
                data={"reason": "doc_ownership_forbidden", "doc_id": doc_id, "user_id": user.id},
            )
        raise HTTPException(
            status_code=403,
            detail="You do not have permission to access this document.",
        )


def record_doc_owner(doc_id: str, user: User) -> None:
    """Record ownership of doc_id for user."""
    doc_ownership_store.set_owner(doc_id=doc_id, user_id=user.id)
