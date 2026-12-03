"""
gateway/auth — Authentication & Document Ownership Package
===========================================================

Provides OAuth2 / OpenID Connect authentication, session management,
role/user dependencies, and isolated document ownership verification.
"""

from gateway.auth.config import (
    is_auth_enabled,
    is_dev_login_enabled,
    is_google_configured,
    get_frontend_url,
    get_oauth_redirect_uri,
    get_auth_secret_key,
)
from gateway.auth.deps import require_user, verify_doc_owner, record_doc_owner, DEV_USER
from gateway.auth.models import User
from gateway.auth.oauth import check_google_reachability
from gateway.auth.routes import router as auth_router
from gateway.auth.store import user_store, doc_ownership_store

__all__ = [
    "auth_router",
    "require_user",
    "verify_doc_owner",
    "record_doc_owner",
    "User",
    "DEV_USER",
    "is_auth_enabled",
    "is_dev_login_enabled",
    "is_google_configured",
    "get_frontend_url",
    "get_oauth_redirect_uri",
    "check_google_reachability",
    "user_store",
    "doc_ownership_store",
]
