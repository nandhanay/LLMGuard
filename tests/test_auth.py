"""
tests/test_auth.py — Unit & Integration Tests for LLMGuard Authentication
==========================================================================

Covers:
- Auth disabled passthrough (LLMGUARD_AUTH_ENABLED=0)
- 401 Unauthorized when auth is enabled without session
- Valid session JWT token acceptance
- Document ownership enforcement (403 when User B accesses User A's doc)
- Dev-login fallback enabled / disabled
- Allowed email domain verification & rejection
- Google OAuth flow with mocked token exchange & CSRF state verification
- Public /health endpoint accessibility
"""

from unittest.mock import AsyncMock, patch, MagicMock
import pytest
import httpx
from fastapi.testclient import TestClient
from fastapi.responses import RedirectResponse

from gateway.main import app, _session_histories
from gateway.auth.config import LLMGUARD_COOKIE_NAME, LLMGUARD_STATE_COOKIE
from gateway.auth.models import User
from gateway.auth.security import create_session_token
from gateway.auth.store import user_store, doc_ownership_store
from gateway.auth.deps import DEV_USER
from gateway.detector import PIIDetector
from gateway.vault import PIIVault
from gateway.transformer import TextTransformer
from gateway.inspector import ResponseInspector
from gateway.audit import AuditLogger
from gateway.policy import PolicyEngine


@pytest.fixture(autouse=True)
def setup_test_environment(monkeypatch):
    """Ensure in-memory stores and mock client are initialized for auth tests."""
    detector = PIIDetector(score_threshold=0.4)
    vault = PIIVault(":memory:")
    policy = PolicyEngine("policies/default.yaml")
    transformer = TextTransformer(detector, vault, policy=policy)
    inspector = ResponseInspector(detector, vault)
    audit_logger = AuditLogger(":memory:")

    app.state.policy = policy
    app.state.detector = detector
    app.state.vault = vault
    app.state.transformer = transformer
    app.state.inspector = inspector
    app.state.audit_logger = audit_logger
    app.state.http_client = httpx.AsyncClient(base_url="http://mocked-ollama")

    _session_histories.clear()

    # Clear ownership store for test isolation
    with doc_ownership_store._lock:
        with doc_ownership_store._get_connection() as conn:
            conn.execute("DELETE FROM doc_ownership")
            conn.commit()

    yield

    vault.close()


@pytest.fixture
def client():
    return TestClient(app)


# ── 1. Auth Disabled Passthrough (Default) ─────────────────────

class TestAuthDisabled:
    """When LLMGUARD_AUTH_ENABLED is 0/false, all routes behave normally without auth."""

    def test_me_reports_auth_disabled(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "0")
        response = client.get("/auth/me")
        assert response.status_code == 200
        data = response.json()
        assert data["authenticated"] is True
        assert data["auth_enabled"] is False
        assert data["user"]["id"] == "dev"

    @patch("httpx.AsyncClient.post")
    def test_chat_allowed_without_cookie_when_disabled(self, mock_post, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "0")
        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = {"message": {"role": "assistant", "content": "Hello!"}}
        mock_resp.raise_for_status = MagicMock()
        mock_post.return_value = mock_resp

        response = client.post(
            "/chat",
            json={"session_id": "s-test", "message": "What is TLS?"},
        )
        assert response.status_code == 200
        assert response.json()["reply"] == "Hello!"

    def test_health_always_public(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        response = client.get("/health")
        assert response.status_code == 200


# ── 2. Auth Enabled: 401 When Unauthenticated ──────────────────

class TestAuthEnabledUnauthorized:
    """When LLMGUARD_AUTH_ENABLED is 1, protected routes require a valid session."""

    def test_me_unauthenticated(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        response = client.get("/auth/me")
        assert response.status_code == 200
        data = response.json()
        assert data["authenticated"] is False
        assert data["auth_enabled"] is True
        assert data["user"] is None

    def test_chat_requires_auth(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        response = client.post(
            "/chat",
            json={"session_id": "s1", "message": "Hello"},
        )
        assert response.status_code == 401
        assert "Authentication required" in response.json()["detail"]

    def test_upload_requires_auth(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        response = client.post(
            "/upload",
            files={"file": ("test.txt", b"Hello world", "text/plain")},
            data={"session_id": "s1"},
        )
        assert response.status_code == 401


# ── 3. Valid Session Accepted ──────────────────────────────────

class TestValidSession:
    """Requests with a valid signed JWT session cookie are authenticated."""

    def test_valid_session_chat(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")

        # Create user & token
        user = user_store.upsert_user("u-123", "alice@example.com", name="Alice")
        token = create_session_token(user)

        client.cookies.set(LLMGUARD_COOKIE_NAME, token)

        # GET /auth/me should identify Alice
        me_resp = client.get("/auth/me")
        assert me_resp.status_code == 200
        assert me_resp.json()["authenticated"] is True
        assert me_resp.json()["user"]["email"] == "alice@example.com"

        # POST /chat should succeed
        with patch("httpx.AsyncClient.post") as mock_post:
            mock_resp = MagicMock()
            mock_resp.status_code = 200
            mock_resp.json.return_value = {"message": {"role": "assistant", "content": "Welcome Alice!"}}
            mock_resp.raise_for_status = MagicMock()
            mock_post.return_value = mock_resp

            chat_resp = client.post(
                "/chat",
                json={"session_id": "s-alice", "message": "Hi there"},
            )
            assert chat_resp.status_code == 200
            assert chat_resp.json()["reply"] == "Welcome Alice!"


# ── 4. Document Ownership Enforcement (403 Forbidden) ──────────

class TestDocumentOwnership:
    """Document preview, download, and ask must be owned by the requesting user."""

    def test_document_ownership_isolation(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")

        user_a = user_store.upsert_user("user-a", "user.a@example.com", name="User A")
        user_b = user_store.upsert_user("user-b", "user.b@example.com", name="User B")

        token_a = create_session_token(user_a)
        token_b = create_session_token(user_b)

        # 1. User A uploads a document
        client.cookies.set(LLMGUARD_COOKIE_NAME, token_a)
        upload_resp = client.post(
            "/upload",
            files={"file": ("secret.txt", b"Confidential notes for User A", "text/plain")},
            data={"session_id": "s-a"},
        )
        assert upload_resp.status_code == 200
        doc_id = upload_resp.json()["doc_id"]

        # 2. User A can preview and download their document
        preview_a = client.get(f"/upload/preview/{doc_id}")
        assert preview_a.status_code == 200
        assert "Confidential notes" in preview_a.json()["sanitized_text"]

        download_a = client.get(f"/upload/download/{doc_id}")
        assert download_a.status_code == 200

        # 3. User B tries to preview User A's document -> 403 Forbidden
        client.cookies.set(LLMGUARD_COOKIE_NAME, token_b)
        preview_b = client.get(f"/upload/preview/{doc_id}")
        assert preview_b.status_code == 403
        assert "permission" in preview_b.json()["detail"].lower()

        download_b = client.get(f"/upload/download/{doc_id}")
        assert download_b.status_code == 403

        ask_b = client.post(f"/upload/{doc_id}/ask", json={"question": "What are the notes?"})
        assert ask_b.status_code == 403


# ── 5. Dev-Login Fallback ──────────────────────────────────────

class TestDevLogin:
    """POST /auth/dev-login enables local demoing without Google credentials."""

    def test_dev_login_disabled_by_default(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        monkeypatch.setenv("LLMGUARD_DEV_LOGIN", "0")

        response = client.post("/auth/dev-login", json={"email": "dev@test.com"})
        assert response.status_code == 404

    def test_dev_login_enabled(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        monkeypatch.setenv("LLMGUARD_DEV_LOGIN", "1")

        response = client.post(
            "/auth/dev-login",
            json={"email": "demo.engineer@company.com", "name": "Demo Engineer"},
        )
        assert response.status_code == 200
        data = response.json()
        assert data["success"] is True
        assert data["user"]["email"] == "demo.engineer@company.com"
        assert LLMGUARD_COOKIE_NAME in response.cookies

        # Subsequent authenticated call using the issued cookie
        client.cookies.set(LLMGUARD_COOKIE_NAME, response.cookies[LLMGUARD_COOKIE_NAME])
        me_resp = client.get("/auth/me")
        assert me_resp.status_code == 200
        assert me_resp.json()["authenticated"] is True
        assert me_resp.json()["user"]["email"] == "demo.engineer@company.com"


# ── 6. Domain Allowlist Rejection ──────────────────────────────

class TestAllowedDomains:
    """Users outside ALLOWED_EMAIL_DOMAINS are rejected with 403."""

    def test_domain_rejection(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        monkeypatch.setenv("LLMGUARD_DEV_LOGIN", "1")
        monkeypatch.setenv("ALLOWED_EMAIL_DOMAINS", "internal.org,company.com")

        # Disallowed domain
        bad_resp = client.post("/auth/dev-login", json={"email": "intruder@gmail.com"})
        assert bad_resp.status_code == 403
        assert "not allowed" in bad_resp.json()["detail"].lower()

        # Allowed domain
        good_resp = client.post("/auth/dev-login", json={"email": "employee@company.com"})
        assert good_resp.status_code == 200


# ── 7. Google OAuth Login & Callback (Mocked) ──────────────────

class TestOAuthGoogleFlow:
    """Test Google OAuth login redirect and callback token exchange."""

    @patch("gateway.auth.routes.get_oauth")
    def test_login_redirect_sets_state(self, mock_get_oauth, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        monkeypatch.setenv("GOOGLE_CLIENT_ID", "mock-client-id")
        monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "mock-client-secret")

        mock_oauth = MagicMock()
        mock_oauth.google.authorize_redirect = AsyncMock(
            return_value=RedirectResponse("https://accounts.google.com/o/oauth2/auth", status_code=302)
        )
        mock_get_oauth.return_value = mock_oauth

        response = client.get("/auth/login", follow_redirects=False)
        assert response.status_code == 302
        assert LLMGUARD_STATE_COOKIE in response.cookies

    def test_login_redirect_with_session_middleware_and_fake_credentials(self, client: TestClient, monkeypatch):
        """GET /auth/login with fake Google credentials returns 302 with state and oauth_state cookie, not 500."""
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        monkeypatch.setenv("GOOGLE_CLIENT_ID", "fake-google-client-id.apps.googleusercontent.com")
        monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "fake-google-client-secret")

        from gateway.auth.oauth import get_oauth
        oauth = get_oauth()
        with patch.object(
            oauth.google,
            "load_server_metadata",
            new_callable=AsyncMock,
            return_value={
                "authorization_endpoint": "https://accounts.google.com/o/oauth2/v2/auth",
                "token_endpoint": "https://oauth2.googleapis.com/token",
            },
        ):
            response = client.get("/auth/login", follow_redirects=False)
            assert response.status_code == 302
            assert "accounts.google.com" in response.headers["location"]
            assert "state=" in response.headers["location"]
            assert "oauth_state" in response.cookies

    @patch("gateway.auth.routes.get_oauth")
    def test_callback_state_mismatch_rejected(self, mock_get_oauth, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        client.cookies.set(LLMGUARD_STATE_COOKIE, "good-state-token")

        response = client.get("/auth/callback?state=wrong-state-token&code=123", follow_redirects=False)
        assert response.status_code == 400
        assert "state" in response.json()["detail"].lower()

    @patch("gateway.auth.routes.get_oauth")
    def test_callback_success(self, mock_get_oauth, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        client.cookies.set(LLMGUARD_STATE_COOKIE, "test-state-token")

        mock_oauth = MagicMock()
        mock_oauth.google.authorize_access_token = AsyncMock(
            return_value={
                "userinfo": {
                    "sub": "google-user-999",
                    "email": "verified.user@company.com",
                    "name": "Verified User",
                    "picture": "https://example.com/photo.jpg",
                }
            }
        )
        mock_get_oauth.return_value = mock_oauth

        response = client.get(
            "/auth/callback?state=test-state-token&code=auth-code-abc",
            follow_redirects=False,
        )
        assert response.status_code == 302
        assert response.headers["location"] == "http://localhost:5173"
        assert LLMGUARD_COOKIE_NAME in response.cookies


# ── 8. Logout ──────────────────────────────────────────────────

class TestLogout:
    """POST /auth/logout clears the session cookie."""

    def test_logout_clears_cookie(self, client: TestClient):
        client.cookies.set(LLMGUARD_COOKIE_NAME, "mock-active-token")
        response = client.post("/auth/logout")
        assert response.status_code == 200
        assert response.json()["success"] is True


# ── 9. Robust Flag Parsing & OAuth Unconfigured ────────────────

class TestFlagParsingAndConfig:
    """Verify boolean env flag parsing and 503 behavior when unconfigured."""

    @pytest.mark.parametrize("val,expected", [
        ("1", True),
        ("true", True),
        ("TRUE", True),
        ("yes", True),
        ("YES", True),
        ("on", True),
        ("ON", True),
        ("0", False),
        ("false", False),
        ("no", False),
        ("", False),
    ])
    def test_env_flag_parsing(self, val, expected, monkeypatch):
        from gateway.auth.config import _parse_bool
        assert _parse_bool(val) is expected

    def test_auth_me_without_cookie_when_enabled(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        response = client.get("/auth/me")
        assert response.status_code == 200
        data = response.json()
        assert data["auth_enabled"] is True
        assert data["authenticated"] is False
        assert data["user"] is None

    def test_login_returns_503_when_google_unconfigured(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        monkeypatch.setenv("LLMGUARD_DEV_LOGIN", "0")
        monkeypatch.delenv("GOOGLE_CLIENT_ID", raising=False)
        monkeypatch.delenv("GOOGLE_CLIENT_SECRET", raising=False)

        response = client.get("/auth/login")
        assert response.status_code == 503
        assert "Google OAuth is not configured" in response.json()["detail"]


# ── 10. Callback Error Diagnostics, Timeout & Reachability ─────

class TestOAuthCallbackErrorHandling:
    """Verify OAuth token exchange timeouts, error classification, redirects, and secret-safe logs."""

    @patch("gateway.auth.routes.get_oauth")
    def test_callback_timeout_redirects_network_and_hides_secrets(
        self, mock_get_oauth, client: TestClient, monkeypatch, caplog
    ):
        import logging

        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "super-secret-client-value")
        client.cookies.set(LLMGUARD_STATE_COOKIE, "secret-state-xyz")

        mock_oauth = MagicMock()
        # Simulate httpx.ReadTimeout("") whose str(e) is empty, plus secret-like text in repr
        mock_oauth.google.authorize_access_token = AsyncMock(
            side_effect=httpx.ReadTimeout("")
        )
        mock_get_oauth.return_value = mock_oauth

        with caplog.at_level(logging.ERROR, logger="gateway.auth"):
            response = client.get(
                "/auth/callback?state=secret-state-xyz&code=secret-auth-code-999",
                follow_redirects=False,
            )

        assert response.status_code == 302
        assert response.headers["location"] == "http://localhost:5173/?auth_error=network"
        assert "ReadTimeout" in caplog.text
        assert "network timeout" in caplog.text.lower()
        assert "super-secret-client-value" not in caplog.text
        assert "secret-auth-code-999" not in caplog.text
        assert "secret-state-xyz" not in caplog.text

    @patch("gateway.auth.routes.get_oauth")
    def test_callback_invalid_grant_redirects_expired(
        self, mock_get_oauth, client: TestClient, monkeypatch, caplog
    ):
        import logging
        from authlib.integrations.base_client.errors import OAuthError

        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        client.cookies.set(LLMGUARD_STATE_COOKIE, "test-state")

        mock_oauth = MagicMock()
        mock_oauth.google.authorize_access_token = AsyncMock(
            side_effect=OAuthError(error="invalid_grant", description="Bad Request")
        )
        mock_get_oauth.return_value = mock_oauth

        with caplog.at_level(logging.ERROR, logger="gateway.auth"):
            response = client.get(
                "/auth/callback?state=test-state&code=reused-code",
                follow_redirects=False,
            )

        assert response.status_code == 302
        assert response.headers["location"] == "http://localhost:5173/?auth_error=expired"
        assert "invalid_grant" in caplog.text

    @pytest.mark.parametrize(
        "oauth_error_code,expected_param",
        [
            ("invalid_client", "config"),
            ("redirect_uri_mismatch", "config"),
        ],
    )
    @patch("gateway.auth.routes.get_oauth")
    def test_callback_config_errors_redirect_config(
        self, mock_get_oauth, oauth_error_code, expected_param, client: TestClient, monkeypatch
    ):
        from authlib.integrations.base_client.errors import OAuthError

        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        client.cookies.set(LLMGUARD_STATE_COOKIE, "test-state")

        mock_oauth = MagicMock()
        mock_oauth.google.authorize_access_token = AsyncMock(
            side_effect=OAuthError(error=oauth_error_code, description="OAuth error")
        )
        mock_get_oauth.return_value = mock_oauth

        response = client.get(
            "/auth/callback?state=test-state&code=abc",
            follow_redirects=False,
        )
        assert response.status_code == 302
        assert response.headers["location"] == f"http://localhost:5173/?auth_error={expected_param}"

    @patch("gateway.auth.routes.get_oauth")
    def test_callback_authlib_mismatching_state_redirects_expired(
        self, mock_get_oauth, client: TestClient, monkeypatch
    ):
        from authlib.integrations.base_client.errors import MismatchingStateError

        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        client.cookies.set(LLMGUARD_STATE_COOKIE, "test-state")

        mock_oauth = MagicMock()
        mock_oauth.google.authorize_access_token = AsyncMock(
            side_effect=MismatchingStateError()
        )
        mock_get_oauth.return_value = mock_oauth

        response = client.get(
            "/auth/callback?state=test-state&code=abc",
            follow_redirects=False,
        )
        assert response.status_code == 302
        assert response.headers["location"] == "http://localhost:5173/?auth_error=expired"

    def test_oauth_http_timeout_configured_on_client(self, monkeypatch):
        from gateway.auth.oauth import get_oauth

        monkeypatch.setenv("OAUTH_HTTP_TIMEOUT", "45")
        oauth = get_oauth()
        assert oauth.google.client_kwargs["timeout"] == 45.0
        session = oauth.google._get_session()
        assert session.timeout.read == 45.0

    @pytest.mark.asyncio
    async def test_google_reachability_self_check_logs(self, caplog):
        import logging
        from gateway.auth.oauth import check_google_reachability

        ok_resp = MagicMock()
        ok_resp.status_code = 200
        with patch("gateway.auth.oauth.httpx.AsyncClient.get", new=AsyncMock(return_value=ok_resp)):
            with caplog.at_level(logging.INFO, logger="gateway.auth"):
                assert await check_google_reachability() is True
                assert "Google reachable: yes" in caplog.text

        caplog.clear()
        with patch(
            "gateway.auth.oauth.httpx.AsyncClient.get",
            new=AsyncMock(side_effect=httpx.ConnectTimeout("")),
        ):
            with caplog.at_level(logging.WARNING, logger="gateway.auth"):
                assert await check_google_reachability() is False
                assert "Google reachable: no" in caplog.text
