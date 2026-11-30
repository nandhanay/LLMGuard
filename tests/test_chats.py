"""
tests/test_chats.py — Unit & Integration Tests for Per-User Chat History
=========================================================================

Verifies:
- User isolation: User A cannot list, read, rename, delete or post into User B's conversation (403/404)
- Conversation limit: returns 409 at the cap; creating works again after deleting one
- Message limit: returns 409 at the cap
- Auto-title uses sanitized prompt: PII (names, phone numbers) never appears in titles
- Placeholder vault isolation: placeholders from User A never resolve for User B
- Auth disabled: works with the anonymous dev user and defaults
- Hard delete: rows are completely removed from both conversations and messages tables
"""

from unittest.mock import AsyncMock, patch, MagicMock
import tempfile
import sqlite3
from pathlib import Path
import pytest
import httpx
from fastapi.testclient import TestClient

from gateway.main import app, _session_histories, _legacy_session_to_conv
from gateway.auth.config import LLMGUARD_COOKIE_NAME
from gateway.auth.models import User
from gateway.auth.security import create_session_token
from gateway.chats.store import ChatStore
import gateway.chats.store as chat_store_module
import gateway.chats.router as chat_router_module
import gateway.main as main_module
from gateway.detector import PIIDetector
from gateway.vault import PIIVault
from gateway.transformer import TextTransformer
from gateway.inspector import ResponseInspector
from gateway.audit import AuditLogger
from gateway.policy import PolicyEngine


@pytest.fixture(autouse=True)
def setup_isolated_chat_env(monkeypatch):
    """Set up isolated in-memory stores and a fresh SQLite chats database for each test."""
    temp_dir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
    test_db_path = Path(temp_dir.name) / "test_chats.db"

    test_chat_store = ChatStore(db_path=test_db_path)

    # Patch global chat_store across all relevant modules
    monkeypatch.setattr(chat_store_module, "chat_store", test_chat_store)
    monkeypatch.setattr(chat_router_module, "chat_store", test_chat_store)
    monkeypatch.setattr(main_module, "chat_store", test_chat_store)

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
    _legacy_session_to_conv.clear()

    yield test_chat_store

    vault.close()
    import gc
    gc.collect()
    try:
        temp_dir.cleanup()
    except Exception:
        pass


@pytest.fixture
def client():
    return TestClient(app)


def make_user_cookie(user_id: str, email: str) -> dict[str, str]:
    user = User(id=user_id, email=email, name=user_id)
    token = create_session_token(user)
    return {LLMGUARD_COOKIE_NAME: token}


# ── 1. User Isolation & Access Control ─────────────────────────

class TestUserIsolation:
    """User A cannot list, view, modify, delete, or chat into User B's conversation."""

    def test_list_conversations_filtered_by_user(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        cookie_a = make_user_cookie("user_a", "a@example.com")
        cookie_b = make_user_cookie("user_b", "b@example.com")

        # User A creates a conversation
        client.post("/conversations", json={"title": "A's Private Chat"}, cookies=cookie_a)

        # User B lists conversations
        res_b = client.get("/conversations", cookies=cookie_b)
        assert res_b.status_code == 200
        data_b = res_b.json()
        assert len(data_b["conversations"]) == 0
        assert data_b["usage"]["count"] == 0

        # User A lists conversations
        res_a = client.get("/conversations", cookies=cookie_a)
        assert res_a.status_code == 200
        data_a = res_a.json()
        assert len(data_a["conversations"]) == 1
        assert data_a["conversations"][0]["title"] == "A's Private Chat"

    def test_user_b_cannot_access_or_modify_user_a_chat(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        cookie_a = make_user_cookie("user_a", "a@example.com")
        cookie_b = make_user_cookie("user_b", "b@example.com")

        res_create = client.post("/conversations", json={"title": "Top Secret"}, cookies=cookie_a)
        conv_id = res_create.json()["id"]

        # GET: User B gets 403 Forbidden
        assert client.get(f"/conversations/{conv_id}", cookies=cookie_b).status_code == 403

        # PATCH: User B gets 403 Forbidden
        assert client.patch(
            f"/conversations/{conv_id}",
            json={"title": "Hacked"},
            cookies=cookie_b,
        ).status_code == 403

        # DELETE: User B gets 403 Forbidden
        assert client.delete(f"/conversations/{conv_id}", cookies=cookie_b).status_code == 403

        # POST /chat into conv_id: User B gets 403 Forbidden
        res_chat = client.post(
            "/chat",
            json={"session_id": "sess_b", "message": "hello", "conversation_id": conv_id},
            cookies=cookie_b,
        )
        assert res_chat.status_code == 403

    def test_nonexistent_conversation_returns_404(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        cookie_a = make_user_cookie("user_a", "a@example.com")

        assert client.get("/conversations/non-existent-id", cookies=cookie_a).status_code == 404
        assert client.patch("/conversations/non-existent-id", json={"title": "t"}, cookies=cookie_a).status_code == 404
        assert client.delete("/conversations/non-existent-id", cookies=cookie_a).status_code == 404
        assert client.post(
            "/chat",
            json={"session_id": "s1", "message": "hi", "conversation_id": "non-existent-id"},
            cookies=cookie_a,
        ).status_code == 404


# ── 2. Conversation & Message Limits ───────────────────────────

class TestLimits:
    """Enforce conversation and message limits, returning HTTP 409."""

    def test_conversation_limit_enforced_and_recoverable(self, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        monkeypatch.setenv("MAX_CONVERSATIONS_PER_USER", "3")
        cookie = make_user_cookie("limited_user", "limit@example.com")

        # Create 3 conversations
        c1 = client.post("/conversations", json={"title": "Chat 1"}, cookies=cookie).json()["id"]
        c2 = client.post("/conversations", json={"title": "Chat 2"}, cookies=cookie).json()["id"]
        c3 = client.post("/conversations", json={"title": "Chat 3"}, cookies=cookie).json()["id"]

        # 4th conversation via POST /conversations returns 409
        res_4 = client.post("/conversations", json={"title": "Chat 4"}, cookies=cookie)
        assert res_4.status_code == 409
        err_data = res_4.json()["detail"]
        assert err_data["error"] == "chat_limit_reached"
        assert err_data["limit"] == 3

        # 4th conversation via /chat without conversation_id returns 409
        res_chat = client.post(
            "/chat",
            json={"session_id": "s_new", "message": "New chat attempt"},
            cookies=cookie,
        )
        assert res_chat.status_code == 409
        assert res_chat.json()["detail"]["error"] == "chat_limit_reached"

        # Delete one conversation
        res_del = client.delete(f"/conversations/{c1}", cookies=cookie)
        assert res_del.status_code == 200

        # Now creating a conversation succeeds
        res_retry = client.post("/conversations", json={"title": "Chat 4 Retry"}, cookies=cookie)
        assert res_retry.status_code == 201

    @patch("httpx.AsyncClient.post")
    def test_chat_without_conv_id_at_limit_returns_409_and_recovers_after_delete(
        self, mock_post, client: TestClient, monkeypatch
    ):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        monkeypatch.setenv("MAX_CONVERSATIONS_PER_USER", "3")
        cookie = make_user_cookie("chat_limit_user", "limit_chat@example.com")

        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = {"message": {"role": "assistant", "content": "Assistant reply"}}
        mock_resp.raise_for_status = MagicMock()
        mock_post.return_value = mock_resp

        # Create 3 conversations to reach the limit
        c1 = client.post("/conversations", json={"title": "Chat 1"}, cookies=cookie).json()["id"]
        c2 = client.post("/conversations", json={"title": "Chat 2"}, cookies=cookie).json()["id"]
        c3 = client.post("/conversations", json={"title": "Chat 3"}, cookies=cookie).json()["id"]

        # POST /chat without conversation_id at the limit returns 409 with error chat_limit_reached
        res_blocked = client.post(
            "/chat",
            json={"session_id": "s_limit", "message": "Attempt new chat at limit"},
            cookies=cookie,
        )
        assert res_blocked.status_code == 409
        body = res_blocked.json()
        assert body.get("error") == "chat_limit_reached" or body.get("detail", {}).get("error") == "chat_limit_reached"
        assert body.get("limit") == 3 or body.get("detail", {}).get("limit") == 3

        # Delete one conversation
        res_del = client.delete(f"/conversations/{c1}", cookies=cookie)
        assert res_del.status_code == 200

        # POST /chat without conversation_id works again after deleting one chat
        res_retry = client.post(
            "/chat",
            json={"session_id": "s_retry", "message": "Now it should succeed"},
            cookies=cookie,
        )
        assert res_retry.status_code == 200
        new_conv_id = res_retry.json()["conversation_id"]
        assert new_conv_id is not None
        assert new_conv_id not in (c1, c2, c3)

        # Total count is 3 again
        res_list = client.get("/conversations", cookies=cookie)
        assert res_list.status_code == 200
        assert res_list.json()["usage"]["count"] == 3

    @patch("httpx.AsyncClient.post")
    def test_message_limit_enforced(self, mock_post, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        monkeypatch.setenv("MAX_MESSAGES_PER_CONVERSATION", "2")
        cookie = make_user_cookie("msg_user", "msg@example.com")

        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = {"message": {"role": "assistant", "content": "Assistant reply"}}
        mock_resp.raise_for_status = MagicMock()
        mock_post.return_value = mock_resp

        # Create conversation
        conv_id = client.post("/conversations", json={"title": "Message Limit Test"}, cookies=cookie).json()["id"]

        # Turn 1: adds 1 user msg + 1 assistant msg = 2 messages in conversation
        res_1 = client.post(
            "/chat",
            json={"session_id": "s1", "message": "Hello first", "conversation_id": conv_id},
            cookies=cookie,
        )
        assert res_1.status_code == 200

        # Turn 2: conversation is now at limit (2 messages), should return 409
        res_2 = client.post(
            "/chat",
            json={"session_id": "s1", "message": "Hello second", "conversation_id": conv_id},
            cookies=cookie,
        )
        assert res_2.status_code == 409
        assert res_2.json()["detail"]["error"] == "message_limit_reached"
        assert res_2.json()["detail"]["limit"] == 2


# ── 3. Auto-Titling Without PII ────────────────────────────────

class TestAutoTitling:
    """Auto-title is generated from sanitized text so PII never appears in title."""

    @patch("httpx.AsyncClient.post")
    def test_auto_title_uses_sanitized_prompt(self, mock_post, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        cookie = make_user_cookie("title_user", "title@example.com")

        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = {"message": {"role": "assistant", "content": "Reply"}}
        mock_resp.raise_for_status = MagicMock()
        mock_post.return_value = mock_resp

        # Send a prompt containing sensitive PII
        raw_prompt = "My name is Rahul Sharma and my phone is +91 98765 43210 please."
        res = client.post(
            "/chat",
            json={"session_id": "s_auto", "message": raw_prompt},
            cookies=cookie,
        )
        assert res.status_code == 200
        conv_id = res.json()["conversation_id"]

        # Fetch conversation metadata
        conv_res = client.get(f"/conversations/{conv_id}", cookies=cookie)
        assert conv_res.status_code == 200
        title = conv_res.json()["title"]

        # The title must NOT contain the sensitive personal details
        assert "Rahul Sharma" not in title
        assert "+91 98765 43210" not in title
        # The title must contain the placeholder
        assert "PERSON_1" in title or "PHONE_NUMBER" in title


# ── 4. Placeholder & Vault Isolation ───────────────────────────

class TestPlaceholderVaultIsolation:
    """Placeholders from User A's session do not resolve for User B."""

    @patch("httpx.AsyncClient.post")
    def test_placeholders_scoped_per_user_and_conversation(self, mock_post, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        cookie_a = make_user_cookie("user_a", "a@company.com")
        cookie_b = make_user_cookie("user_b", "b@company.com")

        # Mock LLM echoing back the placeholder
        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = {"message": {"role": "assistant", "content": "Your email is EMAIL_ADDRESS_1."}}
        mock_resp.raise_for_status = MagicMock()
        mock_post.return_value = mock_resp

        # User A sends their sensitive email
        res_a = client.post(
            "/chat",
            json={"session_id": "sess_a", "message": "My confidential email is alice.secret@company.com"},
            cookies=cookie_a,
        )
        assert res_a.status_code == 200
        assert "alice.secret@company.com" in res_a.json()["reply"]

        # User B in a different conversation receives the placeholder EMAIL_ADDRESS_1
        res_b = client.post(
            "/chat",
            json={"session_id": "sess_b", "message": "What is EMAIL_ADDRESS_1?"},
            cookies=cookie_b,
        )
        assert res_b.status_code == 200
        # For User B, EMAIL_ADDRESS_1 is NOT in User B's vault, so Alice's secret does not leak!
        assert "alice.secret@company.com" not in res_b.json()["reply"]


# ── 5. Hard Deletion & Foreign Key Cascading ───────────────────

class TestHardDelete:
    """Deleting a conversation removes all records from both SQLite tables."""

    @patch("httpx.AsyncClient.post")
    def test_hard_delete_purges_rows_completely(self, mock_post, client: TestClient, monkeypatch, setup_isolated_chat_env):
        test_store = setup_isolated_chat_env
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        cookie = make_user_cookie("purge_user", "purge@example.com")

        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = {"message": {"role": "assistant", "content": "Sure thing."}}
        mock_resp.raise_for_status = MagicMock()
        mock_post.return_value = mock_resp

        # Create conversation with messages
        res_chat = client.post(
            "/chat",
            json={"session_id": "s_purge", "message": "Message to be purged"},
            cookies=cookie,
        )
        assert res_chat.status_code == 200
        conv_id = res_chat.json()["conversation_id"]

        # Confirm rows exist in SQLite
        with test_store._get_connection() as conn:
            c_cnt = conn.execute("SELECT COUNT(*) FROM conversations WHERE id = ?", (conv_id,)).fetchone()[0]
            m_cnt = conn.execute("SELECT COUNT(*) FROM messages WHERE conversation_id = ?", (conv_id,)).fetchone()[0]
            assert c_cnt == 1
            assert m_cnt == 2  # 1 user + 1 assistant

        # Delete conversation
        res_del = client.delete(f"/conversations/{conv_id}", cookies=cookie)
        assert res_del.status_code == 200

        # Confirm rows are completely gone
        with test_store._get_connection() as conn:
            c_cnt = conn.execute("SELECT COUNT(*) FROM conversations WHERE id = ?", (conv_id,)).fetchone()[0]
            m_cnt = conn.execute("SELECT COUNT(*) FROM messages WHERE conversation_id = ?", (conv_id,)).fetchone()[0]
            assert c_cnt == 0
            assert m_cnt == 0


# ── 6. Auth Disabled Fallback ──────────────────────────────────

class TestAuthDisabledChats:
    """When LLMGUARD_AUTH_ENABLED=0, chat history works with default dev user."""

    @patch("httpx.AsyncClient.post")
    def test_conversations_work_with_dev_user(self, mock_post, client: TestClient, monkeypatch):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "0")

        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = {"message": {"role": "assistant", "content": "Dev response"}}
        mock_resp.raise_for_status = MagicMock()
        mock_post.return_value = mock_resp

        # Create conversation
        res_create = client.post("/conversations", json={"title": "Dev Chat"})
        assert res_create.status_code == 201
        conv_id = res_create.json()["id"]

        # Chat into it
        res_chat = client.post(
            "/chat",
            json={"session_id": "s_dev", "message": "Hello from dev", "conversation_id": conv_id},
        )
        assert res_chat.status_code == 200

        # List conversations
        res_list = client.get("/conversations")
        assert res_list.status_code == 200
        assert len(res_list.json()["conversations"]) == 1


# ── 7. New Chat Separation ────────────────────────────────────

class TestNewChatSeparation:
    """Verifies that calls to /chat without conversation_id create separate conversations."""

    @patch("httpx.AsyncClient.post")
    def test_two_calls_without_conversation_id_create_separate_conversations(
        self, mock_post, client: TestClient, monkeypatch
    ):
        monkeypatch.setenv("LLMGUARD_AUTH_ENABLED", "1")
        cookie = make_user_cookie("user_newchat", "user_newchat@test.com")

        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = {"message": {"role": "assistant", "content": "Reply"}}
        mock_resp.raise_for_status = MagicMock()
        mock_post.return_value = mock_resp

        # Call 1: without conversation_id
        res1 = client.post(
            "/chat",
            json={"session_id": "s_new1", "message": "First new chat message"},
            cookies=cookie,
        )
        assert res1.status_code == 200
        conv_id_1 = res1.json()["conversation_id"]
        assert conv_id_1 is not None

        # Call 2: without conversation_id
        res2 = client.post(
            "/chat",
            json={"session_id": "s_new2", "message": "Second new chat message"},
            cookies=cookie,
        )
        assert res2.status_code == 200
        conv_id_2 = res2.json()["conversation_id"]
        assert conv_id_2 is not None

        # Must be two distinct conversations
        assert conv_id_1 != conv_id_2

        # Call 3: with conversation_id of first conversation (appends to it)
        res3 = client.post(
            "/chat",
            json={"session_id": "s_new1", "message": "Third message to first chat", "conversation_id": conv_id_1},
            cookies=cookie,
        )
        assert res3.status_code == 200
        assert res3.json()["conversation_id"] == conv_id_1

        # Check GET /conversations returns exactly 2 conversations
        res_list = client.get("/conversations", cookies=cookie)
        assert res_list.status_code == 200
        data = res_list.json()
        assert len(data["conversations"]) == 2
        assert data["usage"]["count"] == 2

        # Verify messages inside conv 1 (should have 2 turns = 4 messages: 2 user + 2 assistant)
        res_conv1 = client.get(f"/conversations/{conv_id_1}", cookies=cookie)
        assert res_conv1.status_code == 200
        assert len(res_conv1.json()["messages"]) == 4

        # Verify messages inside conv 2 (should have 1 turn = 2 messages: 1 user + 1 assistant)
        res_conv2 = client.get(f"/conversations/{conv_id_2}", cookies=cookie)
        assert res_conv2.status_code == 200
        assert len(res_conv2.json()["messages"]) == 2

