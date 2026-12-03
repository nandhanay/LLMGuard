"""
gateway/auth/routes.py — Authentication Endpoints & OAuth Callbacks
===================================================================

Endpoints for Google OAuth2 / OpenID Connect login, callback, logout,
session inspection (/auth/me), and dev-login fallback.
"""

from __future__ import annotations

import logging
import re
import uuid
from typing import Optional

import httpx
from authlib.integrations.base_client.errors import MismatchingStateError, OAuthError
from fastapi import APIRouter, Request, Response, HTTPException, status
from fastapi.responses import RedirectResponse, JSONResponse

from gateway.auth.config import (
    is_auth_enabled,
    is_dev_login_enabled,
    is_google_configured,
    is_email_domain_allowed,
    get_google_client_secret,
    get_oauth_redirect_uri,
    get_frontend_url,
    LLMGUARD_STATE_COOKIE,
)
from gateway.auth.deps import DEV_USER, get_current_user_optional
from gateway.auth.models import AuthMeResponse, DevLoginRequest, AuthSuccessResponse
from gateway.auth.oauth import get_oauth
from gateway.auth.security import (
    auth_rate_limiter,
    create_session_token,
    set_session_cookie,
    delete_session_cookie,
    set_state_cookie,
    delete_state_cookie,
    generate_oauth_state,
    verify_oauth_state,
    log_auth_audit_event,
)
from gateway.auth.store import user_store

logger = logging.getLogger("gateway.auth")

router = APIRouter()

_SENSITIVE_PARAM_RE = re.compile(
    r"(?i)(code|state|client_secret|access_token|id_token|refresh_token|cookie)=([^\s&'\"\\,)]+)"
)


def _sanitize_oauth_log_text(text: str) -> str:
    """Strip sensitive OAuth tokens, codes, states, and client secrets from log strings."""
    cleaned = _SENSITIVE_PARAM_RE.sub(r"\1=[REDACTED]", text)
    secret = get_google_client_secret()
    if secret:
        cleaned = cleaned.replace(secret, "[REDACTED]")
    return cleaned


def _classify_oauth_exception(exc: Exception) -> tuple[str, str]:
    """Return (frontend_auth_error_code, one_line_reason) for an OAuth callback error."""
    if isinstance(exc, MismatchingStateError) or getattr(exc, "error", "") == "mismatching_state":
        return "expired", "state mismatch (missing or expired oauth_state cookie)"

    if isinstance(
        exc,
        (httpx.TimeoutException, httpx.ConnectError, httpx.RequestError, TimeoutError, OSError),
    ):
        return "network", f"network timeout/connection error reaching Google ({type(exc).__name__})"

    oauth_err = (getattr(exc, "error", "") or "").lower()
    desc = (getattr(exc, "description", "") or str(exc) or "").lower()
    combined = f"{oauth_err} {desc}"

    if "invalid_grant" in combined:
        return "expired", "invalid_grant (authorization code reused or expired)"
    if "invalid_client" in combined:
        return "config", "invalid_client (wrong Google client ID or secret)"
    if "redirect_uri_mismatch" in combined:
        return "config", "redirect_uri_mismatch (callback URI mismatch)"
    if "access_denied" in combined:
        return "denied", "access_denied (user cancelled Google sign-in)"
    if "mismatching_state" in combined or "state" in oauth_err:
        return "expired", "state mismatch (missing or expired oauth_state cookie)"
    if "timeout" in combined or "connect" in combined:
        return "network", f"network error reaching Google ({type(exc).__name__})"

    return "failed", f"token exchange error ({type(exc).__name__})"


def _auth_error_redirect(error_code: str) -> RedirectResponse:
    """Redirect browser to FRONTEND_URL with a short auth_error code."""
    url = f"{get_frontend_url()}/?auth_error={error_code}"
    resp = RedirectResponse(url=url, status_code=status.HTTP_302_FOUND)
    delete_state_cookie(resp)
    return resp


# ── GET /auth/me ───────────────────────────────────────────────

@router.get("/me", response_model=AuthMeResponse)
async def get_me(request: Request):
    """
    Return current authentication status.
    If auth is disabled (LLMGUARD_AUTH_ENABLED=0), reports auth_enabled=False
    and authenticated=True with the anonymous DEV_USER.
    """
    if not is_auth_enabled():
        return AuthMeResponse(
            authenticated=True,
            auth_enabled=False,
            dev_login_enabled=False,
            user=DEV_USER,
        )

    user = await get_current_user_optional(request)
    dev_enabled = is_dev_login_enabled()

    if user:
        return AuthMeResponse(
            authenticated=True,
            auth_enabled=True,
            dev_login_enabled=dev_enabled,
            user=user,
        )

    return AuthMeResponse(
        authenticated=False,
        auth_enabled=True,
        dev_login_enabled=dev_enabled,
        user=None,
    )


# ── GET /auth/login ────────────────────────────────────────────

@router.get("/login")
async def login(request: Request):
    """
    Initiate Google OAuth2 / OpenID Connect authorization.
    Generates a secure state parameter for CSRF defense and redirects to Google.
    """
    auth_rate_limiter.check(request)

    if not is_auth_enabled():
        return RedirectResponse(url=get_frontend_url(), status_code=status.HTTP_302_FOUND)

    if not is_google_configured() and not is_dev_login_enabled():
        logger.error(
            "Authentication is enabled but Google OAuth is not configured and LLMGUARD_DEV_LOGIN is not enabled."
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env, or enable LLMGUARD_DEV_LOGIN=1 for development.",
        )

    oauth = get_oauth()
    state = generate_oauth_state()
    redirect_uri = get_oauth_redirect_uri()

    try:
        redirect_response = await oauth.google.authorize_redirect(
            request, redirect_uri, state=state
        )
    except Exception as e:
        logger.error("Failed to generate Google authorize redirect: %s", e)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"OAuth configuration error: {str(e)}",
        )

    set_state_cookie(redirect_response, state, request)
    return redirect_response


# ── GET /auth/callback ─────────────────────────────────────────

@router.get("/callback")
async def callback(request: Request):
    """
    Handle Google OAuth callback.
    Validates CSRF state, exchanges authorization code for ID token,
    checks allowed domains, registers the user, and sets the session cookie.
    """
    auth_rate_limiter.check(request)

    if not is_auth_enabled():
        return RedirectResponse(url=get_frontend_url(), status_code=status.HTTP_302_FOUND)

    # 1. CSRF State Verification
    received_state = request.query_params.get("state", "")
    stored_state = request.cookies.get(LLMGUARD_STATE_COOKIE)

    if not verify_oauth_state(received_state, stored_state):
        state_reason = (
            "missing state cookie"
            if not stored_state
            else "state mismatch between query and cookie"
        )
        logger.warning("OAuth callback CSRF state check failed: %s", state_reason)
        log_auth_audit_event(
            request=request,
            event_type="auth_denied",
            data={"reason": "invalid_oauth_state"},
        )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or missing OAuth state parameter (CSRF detected).",
        )

    # 2. Token Exchange & User Info
    oauth = get_oauth()
    try:
        token = await oauth.google.authorize_access_token(request)
    except Exception as e:
        error_code, reason = _classify_oauth_exception(e)
        safe_repr = _sanitize_oauth_log_text(repr(e))
        logger.exception(
            "OAuth token exchange failed [%s]: %s | %s",
            type(e).__name__,
            reason,
            safe_repr,
        )
        log_auth_audit_event(
            request=request,
            event_type="auth_denied",
            data={"reason": "token_exchange_failed", "cause": error_code},
        )
        return _auth_error_redirect(error_code)

    # Extract user profile information
    userinfo = token.get("userinfo")
    if not userinfo and "id_token" in token:
        try:
            userinfo = await oauth.google.parse_id_token(request, token)
        except Exception as e:
            error_code, reason = _classify_oauth_exception(e)
            safe_repr = _sanitize_oauth_log_text(repr(e))
            logger.exception(
                "OAuth ID token parsing failed [%s]: %s | %s",
                type(e).__name__,
                reason,
                safe_repr,
            )
            return _auth_error_redirect(error_code)
    if not userinfo:
        userinfo = token

    email = userinfo.get("email")
    if not email:
        logger.error("OAuth callback completed without a valid email claim in userinfo.")
        return _auth_error_redirect("failed")

    # 3. Domain Allowlist Enforcement
    if not is_email_domain_allowed(email):
        log_auth_audit_event(
            request=request,
            event_type="auth_denied",
            data={"reason": "domain_not_allowed", "email_domain": email.split("@")[-1]},
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Sign-in not allowed for domain '{email.split('@')[-1]}'.",
        )

    user_id = str(userinfo.get("sub") or uuid.uuid5(uuid.NAMESPACE_DNS, email))
    name = userinfo.get("name")
    picture = userinfo.get("picture")

    # 4. Upsert User in SQLite Store
    user = user_store.upsert_user(
        user_id=user_id,
        email=email,
        name=name,
        picture=picture,
    )

    # 5. Issue Session JWT and Set Cookie
    session_token = create_session_token(user)
    log_auth_audit_event(
        request=request,
        event_type="user_login",
        data={"user_id": user.id, "auth_provider": "google"},
    )

    response = RedirectResponse(url=get_frontend_url(), status_code=status.HTTP_302_FOUND)
    set_session_cookie(response, session_token, request)
    delete_state_cookie(response)
    return response


# ── POST /auth/logout ──────────────────────────────────────────

@router.post("/auth/logout", response_model=AuthSuccessResponse)
@router.post("/logout", response_model=AuthSuccessResponse)
async def logout(request: Request):
    """
    Log out the current user and clear the session cookie.
    """
    auth_rate_limiter.check(request)

    user = await get_current_user_optional(request)
    if user:
        log_auth_audit_event(
            request=request,
            event_type="user_logout",
            data={"user_id": user.id},
        )

    response = JSONResponse(content={"success": True, "message": "Successfully logged out."})
    delete_session_cookie(response)
    return response


# ── POST /auth/dev-login ───────────────────────────────────────

@router.post("/dev-login", response_model=AuthSuccessResponse)
async def dev_login(payload: DevLoginRequest, request: Request):
    """
    Development login fallback when Google credentials are not configured.
    Exposed ONLY when LLMGUARD_AUTH_ENABLED=1 and LLMGUARD_DEV_LOGIN=1.
    Never enabled by default.
    """
    auth_rate_limiter.check(request)

    if not is_auth_enabled() or not is_dev_login_enabled():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Dev login is disabled. Set LLMGUARD_DEV_LOGIN=1 to enable.",
        )

    email = payload.email.strip().lower()

    # Check domain allowlist if configured
    if not is_email_domain_allowed(email):
        log_auth_audit_event(
            request=request,
            event_type="auth_denied",
            data={"reason": "domain_not_allowed", "email_domain": email.split("@")[-1]},
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Sign-in not allowed for domain '{email.split('@')[-1]}'.",
        )

    user_id = f"dev_{uuid.uuid5(uuid.NAMESPACE_DNS, email)}"
    name = payload.name.strip() if payload.name else email.split("@")[0].title()

    user = user_store.upsert_user(
        user_id=user_id,
        email=email,
        name=name,
        picture=None,
    )

    session_token = create_session_token(user)
    log_auth_audit_event(
        request=request,
        event_type="user_login",
        data={"user_id": user.id, "auth_provider": "dev_login"},
    )

    response = JSONResponse(
        content={
            "success": True,
            "message": "Dev login successful",
            "user": user.model_dump(),
        }
    )
    set_session_cookie(response, session_token, request)
    return response
