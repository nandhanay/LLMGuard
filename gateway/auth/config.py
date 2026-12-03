"""
gateway/auth/config.py — Authentication Configuration & Environment Helpers
===========================================================================

Controls whether authentication is enabled, secret keys, OAuth parameters,
and allowlists. All settings default to safe/disabled values.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Optional
from dotenv import load_dotenv

# Ensure .env from repo root is loaded reliably
_REPO_ROOT = Path(__file__).resolve().parent.parent.parent
_ENV_PATH = _REPO_ROOT / ".env"
if _ENV_PATH.is_file():
    load_dotenv(dotenv_path=_ENV_PATH, override=False)


def _parse_bool(val: Optional[str], default: bool = False) -> bool:
    """Parse boolean env flag robustly: 1, true, yes, on (case-insensitive) are True."""
    if val is None:
        return default
    return val.strip().lower() in ("1", "true", "yes", "on")


def is_auth_enabled() -> bool:
    """Return True if LLMGuard authentication is enabled via env var."""
    return _parse_bool(os.getenv("LLMGUARD_AUTH_ENABLED", "0"))


def is_dev_login_enabled() -> bool:
    """Return True if dev-login fallback is enabled (never enabled by default)."""
    return _parse_bool(os.getenv("LLMGUARD_DEV_LOGIN", "0"))


def get_google_client_id() -> str:
    """Return Google OAuth2 Client ID from environment."""
    return os.getenv("GOOGLE_CLIENT_ID", "").strip()


def get_google_client_secret() -> str:
    """Return Google OAuth2 Client Secret from environment."""
    return os.getenv("GOOGLE_CLIENT_SECRET", "").strip()


def is_google_configured() -> bool:
    """Return True if both Google Client ID and Secret are configured."""
    return bool(get_google_client_id() and get_google_client_secret())


def get_frontend_url() -> str:
    """Return Frontend base URL for OAuth redirects (default: http://localhost:5173)."""
    return os.getenv("FRONTEND_URL", "http://localhost:5173").strip().rstrip("/")


def get_auth_secret_key() -> str:
    """Return secret key used for signing session JWTs and state cookies."""
    return os.getenv("AUTH_SECRET_KEY", "llmguard-auth-fallback-secret-key-32chars!!").strip()


def get_oauth_redirect_uri() -> str:
    """Return OAuth redirect URI."""
    return os.getenv("OAUTH_REDIRECT_URI", "http://localhost:8000/auth/callback").strip()


def get_oauth_http_timeout() -> float:
    """Return HTTP timeout in seconds for OAuth metadata, token, and JWKS calls (default: 30)."""
    try:
        val = float(os.getenv("OAUTH_HTTP_TIMEOUT", "30"))
        return val if val > 0 else 30.0
    except ValueError:
        return 30.0


def get_allowed_email_domains() -> list[str]:
    """
    Return allowed email domains list.
    Empty list means all valid Google email domains are permitted.
    """
    raw = os.getenv("ALLOWED_EMAIL_DOMAINS", "").strip()
    if not raw:
        return []
    return [d.strip().lower() for d in raw.split(",") if d.strip()]


def is_email_domain_allowed(email: str) -> bool:
    """Check if an email's domain is in the allowed domain list."""
    allowed = get_allowed_email_domains()
    if not allowed:
        return True
    if "@" not in email:
        return False
    domain = email.split("@")[-1].strip().lower()
    return domain in allowed


# Cookie Configuration
LLMGUARD_COOKIE_NAME = "llmguard_session"
LLMGUARD_STATE_COOKIE = "llmguard_oauth_state"
SESSION_MAX_AGE_SECONDS = 3600 * 24  # 24 hours
STATE_MAX_AGE_SECONDS = 600          # 10 minutes
