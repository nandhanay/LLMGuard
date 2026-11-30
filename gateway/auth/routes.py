"""
gateway/auth/routes.py — Authentication Endpoints & OAuth Callbacks
===================================================================

Endpoints for Google OAuth2 / OpenID Connect login, callback, logout,
session inspection (/auth/me), and dev-login fallback.
"""

from __future__ import annotations

import logging
import uuid
from typing import Optional

from fastapi import APIRouter, Request, Response, HTTPException, status
from fastapi.responses import RedirectResponse, JSONResponse

from gateway.auth.config import (
    is_auth_enabled,
    is_dev_login_enabled,
    is_google_configured,
    is_email_domain_allowed,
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
        logger.error("OAuth token exchange failed: %s", e)
        log_auth_audit_event(
            request=request,
            event_type="auth_denied",
            data={"reason": "token_exchange_failed"},
        )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Failed to authenticate with Google: {str(e)}",
        )

    # Extract user profile information
    userinfo = token.get("userinfo")
    if not userinfo and "id_token" in token:
        try:
            userinfo = await oauth.google.parse_id_token(request, token)
        except Exception:
            userinfo = {}
    if not userinfo:
        userinfo = token

    email = userinfo.get("email")
    if not email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Google account did not return a valid email address.",
        )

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
