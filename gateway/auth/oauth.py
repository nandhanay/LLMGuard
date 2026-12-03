"""
gateway/auth/oauth.py — Authlib Google OAuth2 / OpenID Connect Setup
=====================================================================

Configures Authlib for Google OAuth2 / OpenID Connect login with an explicit
configurable HTTP timeout and a non-fatal startup reachability check.
"""

from __future__ import annotations

import logging
from typing import Optional
import httpx
from authlib.integrations.starlette_client import OAuth

from gateway.auth.config import (
    get_google_client_id,
    get_google_client_secret,
    get_oauth_http_timeout,
)

logger = logging.getLogger("gateway.auth")

GOOGLE_DISCOVERY_URL = "https://accounts.google.com/.well-known/openid-configuration"

_oauth: Optional[OAuth] = None


def get_oauth() -> OAuth:
    """Return the configured Authlib OAuth registry."""
    global _oauth
    timeout = get_oauth_http_timeout()
    if _oauth is None:
        _oauth = OAuth()
        _oauth.register(
            name="google",
            client_id=get_google_client_id() or "mock-client-id",
            client_secret=get_google_client_secret() or "mock-client-secret",
            server_metadata_url=GOOGLE_DISCOVERY_URL,
            client_kwargs={"scope": "openid email profile", "timeout": timeout},
        )
    else:
        # Ensure runtime timeout changes apply to discovery, token, and JWKS fetches
        _oauth.google.client_kwargs["timeout"] = timeout
    return _oauth


async def check_google_reachability() -> bool:
    """Non-fatal startup check verifying connectivity to Google OIDC discovery."""
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(GOOGLE_DISCOVERY_URL)
            if resp.status_code < 400:
                logger.info("Google reachable: yes (HTTP %d)", resp.status_code)
                return True
            logger.warning("Google reachable: no (HTTP %d)", resp.status_code)
            return False
    except Exception as e:
        logger.warning("Google reachable: no (%s)", type(e).__name__)
        return False
