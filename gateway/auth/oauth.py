"""
gateway/auth/oauth.py — Authlib Google OAuth2 / OpenID Connect Setup
=====================================================================

Configures Authlib for Google OAuth2 / OpenID Connect login.
"""

from __future__ import annotations

from typing import Optional
from authlib.integrations.starlette_client import OAuth

from gateway.auth.config import get_google_client_id, get_google_client_secret

_oauth: Optional[OAuth] = None


def get_oauth() -> OAuth:
    """Return the configured Authlib OAuth registry."""
    global _oauth
    if _oauth is None:
        _oauth = OAuth()
        _oauth.register(
            name="google",
            client_id=get_google_client_id() or "mock-client-id",
            client_secret=get_google_client_secret() or "mock-client-secret",
            server_metadata_url="https://accounts.google.com/.well-known/openid-configuration",
            client_kwargs={"scope": "openid email profile"},
        )
    return _oauth
