"""
tests/test_api.py — Integration Tests for FastAPI Gateway
============================================================

Tests the /chat, /health, and /session endpoints using FastAPI's
TestClient with a mocked Ollama HTTP response.

Run with: pytest tests/test_api.py -v
"""

from unittest.mock import AsyncMock, patch, MagicMock

import pytest
import httpx
from fastapi.testclient import TestClient

from gateway.main import app, _session_histories
from gateway.detector import PIIDetector
from gateway.vault import PIIVault
from gateway.transformer import TextTransformer
from gateway.inspector import ResponseInspector
from gateway.audit import AuditLogger
from gateway.policy import PolicyEngine


# ── Fixtures ──────────────────────────────────────────────────

@pytest.fixture(autouse=True)
def setup_app_state():
    """Configure app state with in-memory vault and test client."""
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

    yield

    vault.close()


@pytest.fixture
def client():
    return TestClient(app)


def mock_ollama_response(reply_text: str):
    """Helper to mock Ollama chat API response."""
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "message": {"role": "assistant", "content": reply_text}
    }
    mock_resp.raise_for_status = MagicMock()
    return mock_resp


# ── Health Endpoint ──────────────────────────────────────────

class TestHealthEndpoint:
    """Test the /health endpoint."""

    def test_health_check(self, client: TestClient):
        response = client.get("/health")
        assert response.status_code == 200
        data = response.json()
        assert "status" in data
        assert "vault_initialized" in data
        assert data["vault_initialized"] is True
        assert data["detector_ready"] is True


# ── Chat Endpoint ────────────────────────────────────────────

class TestChatEndpoint:
    """Test the POST /chat endpoint."""

    @patch("httpx.AsyncClient.post")
    def test_chat_without_pii(self, mock_post, client: TestClient):
        """Message without PII should pass through to Ollama."""
        mock_post.return_value = mock_ollama_response("Hello! How can I help?")

        response = client.post(
            "/chat",
            json={"session_id": "s1", "message": "How does photosynthesis work?"},
        )
        assert response.status_code == 200
        data = response.json()
        assert data["session_id"] == "s1"
        assert data["reply"] == "Hello! How can I help?"
        assert data["pii_detected"] is False
        assert data["entities_found"] == 0
        assert data["processing_time_ms"] > 0

    @patch("httpx.AsyncClient.post")
    def test_chat_sanitizes_pii_before_ollama(self, mock_post, client: TestClient):
        """Ollama should receive ONLY sanitized text, never raw PII."""
        mock_post.return_value = mock_ollama_response("Hello PERSON_1!")

        response = client.post(
            "/chat",
            json={
                "session_id": "s1",
                "message": "My name is Rahul Sharma and my email is rahul@test.com",
            },
        )
        assert response.status_code == 200
        data = response.json()
        assert data["pii_detected"] is True
        assert data["entities_found"] >= 1

        # Check what was sent to Ollama
        call_kwargs = mock_post.call_args
        sent_payload = call_kwargs.kwargs.get("json") or call_kwargs[1].get("json")
        messages = sent_payload["messages"]
        sent_text = messages[-1]["content"]

        # Crucial check: raw PII must NOT be in the payload to Ollama
        assert "Rahul Sharma" not in sent_text
        assert "rahul@test.com" not in sent_text
        # Instead, placeholders should be present
        assert "PERSON_" in sent_text or "EMAIL_ADDRESS_" in sent_text

    @patch("httpx.AsyncClient.post")
    def test_chat_restores_placeholders_in_reply(self, mock_post, client: TestClient):
        """Placeholders in Ollama's reply should be restored to original values."""
        # Ollama responds using the placeholder it received
        mock_post.return_value = mock_ollama_response(
            "Nice to meet you, PERSON_1! How are you?"
        )

        response = client.post(
            "/chat",
            json={"session_id": "s1", "message": "My name is Rahul Sharma."},
        )
        assert response.status_code == 200
        data = response.json()
        # The reply to the USER should have the original name restored
        assert "Rahul Sharma" in data["reply"]
        assert "PERSON_1" not in data["reply"]

    @patch("httpx.AsyncClient.post")
    def test_chat_multi_turn_history(self, mock_post, client: TestClient):
        """Sanitized conversation history should accumulate across turns."""
        mock_post.return_value = mock_ollama_response("Noted!")

        # Turn 1
        client.post(
            "/chat",
            json={"session_id": "s1", "message": "I'm Rahul Sharma."},
        )
        # Turn 2
        client.post(
            "/chat",
            json={"session_id": "s1", "message": "What is my name?"},
        )

        # Check the history sent on Turn 2
        call_kwargs = mock_post.call_args
        sent_payload = call_kwargs.kwargs.get("json") or call_kwargs[1].get("json")
        messages = sent_payload["messages"]

        # Should have 3 messages: user1 (sanitized), assistant1, user2
        assert len(messages) == 3
        # No message in history should contain "Rahul Sharma"
        for msg in messages:
            assert "Rahul Sharma" not in msg["content"]


# ── Error Handling ───────────────────────────────────────────

class TestErrorHandling:
    """Test error conditions."""

    def test_missing_session_id(self, client: TestClient):
        response = client.post("/chat", json={"message": "hello"})
        assert response.status_code == 422  # Validation error

    def test_missing_message(self, client: TestClient):
        response = client.post("/chat", json={"session_id": "s1"})
        assert response.status_code == 422

    def test_empty_message(self, client: TestClient):
        response = client.post("/chat", json={"session_id": "s1", "message": ""})
        assert response.status_code == 422

    @patch("httpx.AsyncClient.post", side_effect=httpx.ConnectError("Connection refused"))
    def test_ollama_down_returns_503(self, mock_post, client: TestClient):
        """When Ollama is unreachable, return 503 with clear message."""
        response = client.post(
            "/chat",
            json={"session_id": "s1", "message": "Hello"},
        )
        assert response.status_code == 503
        assert "Cannot connect to Ollama" in response.json()["detail"]

    def test_chat_blocked_on_credit_card(self, client: TestClient):
        """Requests containing payment cards must be blocked by policy with HTTP 403."""
        response = client.post(
            "/chat",
            json={"session_id": "s_block", "message": "Please charge card 4111-1111-1111-1111 now."},
        )
        assert response.status_code == 403
        assert "Request blocked by privacy policy" in response.json()["detail"]


# ── Session Deletion ─────────────────────────────────────────

class TestSessionDeletion:
    """Test the DELETE /session/{session_id} endpoint."""

    @patch("httpx.AsyncClient.post")
    def test_delete_clears_vault_and_history(self, mock_post, client: TestClient):
        mock_post.return_value = mock_ollama_response("OK")

        # Create some data
        client.post(
            "/chat",
            json={"session_id": "s_del", "message": "I'm Rahul Sharma."},
        )

        # Verify history exists
        assert "s_del" in _session_histories

        # Delete session
        response = client.delete("/session/s_del")
        assert response.status_code == 200
        data = response.json()
        assert data["session_id"] == "s_del"
        assert data["mappings_deleted"] >= 1
        assert data["history_cleared"] is True

        # Verify history is gone
        assert "s_del" not in _session_histories


# ── Document Upload ──────────────────────────────────────────

class TestUploadEndpoint:
    """Test POST /upload, preview, download, and follow-up Q&A."""

    def test_upload_txt_sanitizes_and_downloads(self, client: TestClient):
        content = b"Tenant Priya Sharma, email priya@test.com, PAN AADPE7873B."
        response = client.post(
            "/upload",
            files={"file": ("lease.txt", content, "text/plain")},
            data={"session_id": "s_up"},
        )
        assert response.status_code == 200
        data = response.json()
        assert data["filename"] == "lease.txt"
        assert data["had_pii"] is True
        assert data["entities_found"] >= 2
        assert "Priya Sharma" not in data["sanitized_preview"]
        assert "priya@test.com" not in data["sanitized_preview"]
        assert data["download_url"] == f"/upload/download/{data['doc_id']}"

        # Preview endpoint
        prev_resp = client.get(f"/upload/preview/{data['doc_id']}")
        assert prev_resp.status_code == 200
        assert "Priya Sharma" not in prev_resp.json()["sanitized_text"]

        # Download endpoint
        dl_resp = client.get(data["download_url"])
        assert dl_resp.status_code == 200
        assert "Priya Sharma" not in dl_resp.text

    @patch("httpx.AsyncClient.post")
    def test_upload_with_question_and_followup(self, mock_post, client: TestClient):
        mock_post.return_value = mock_ollama_response(
            "The tenant is PERSON_1 with email EMAIL_ADDRESS_1."
        )
        content = b"Tenant Rahul Sharma, email rahul@test.com."
        resp = client.post(
            "/upload",
            files={"file": ("doc.txt", content, "text/plain")},
            data={"session_id": "s_qa", "question": "Who is the tenant?"},
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["answer"] is not None
        assert "Rahul Sharma" in data["answer"]
        assert "PERSON_1" not in data["answer"]

        # Ensure raw PII was NOT sent to Ollama
        sent_payload = mock_post.call_args.kwargs.get("json")
        sent_content = sent_payload["messages"][-1]["content"]
        assert "Rahul Sharma" not in sent_content
        assert "rahul@test.com" not in sent_content

        # Follow-up question endpoint
        ask_resp = client.post(
            f"/upload/{data['doc_id']}/ask",
            json={"question": "Repeat the email"},
        )
        assert ask_resp.status_code == 200
        assert "rahul@test.com" in ask_resp.json()["answer"]

    def test_upload_rejects_unsupported_type(self, client: TestClient):
        resp = client.post(
            "/upload",
            files={"file": ("bad.exe", b"binary", "application/octet-stream")},
            data={"session_id": "s_bad"},
        )
        assert resp.status_code == 400

    @patch("httpx.AsyncClient.post")
    def test_upload_sanitizes_question_and_doc_separately(self, mock_post, client: TestClient):
        mock_post.return_value = mock_ollama_response("Summary for PERSON_1.")
        content = b"Tenant Rahul Sharma, PAN AADPE7873B."
        resp = client.post(
            "/upload",
            files={"file": ("doc.txt", content, "text/plain")},
            data={
                "session_id": "s_sep",
                "question": "Check PAN for Rahul Sharma",
                "analyze": "true",
            },
        )
        assert resp.status_code == 200
        data = resp.json()
        assert "Rahul Sharma" not in data["sanitized_text"]
        assert "Rahul Sharma" not in data["sanitized_question"]
        assert "PERSON_1" in data["sanitized_text"]
        assert "PERSON_1" in data["sanitized_question"]
        assert "Rahul Sharma" in data["answer"]

    @patch("httpx.AsyncClient.post")
    def test_upload_analyze_without_question(self, mock_post, client: TestClient):
        mock_post.return_value = mock_ollama_response("Document summary for PERSON_1.")
        content = b"Tenant Rahul Sharma."
        resp = client.post(
            "/upload",
            files={"file": ("doc.txt", content, "text/plain")},
            data={"session_id": "s_auto", "analyze": "true"},
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["sanitized_question"] is None
        assert "Rahul Sharma" in data["answer"]


# ── Security & Audit Analytics ───────────────────────────────

class TestAuditAnalyticsEndpoint:
    """Test GET /audit/analytics endpoint and zero-PII guarantees."""

    def test_audit_analytics_empty(self, client: TestClient):
        resp = client.get("/audit/analytics")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total_prompts_scanned"] == 0
        assert data["total_pii_masked"] == 0
        assert data["policy_blocks"] == 0
        assert data["avg_latency_ms"] == 0.0
        assert data["entity_breakdown"] == []
        assert data["recent_events"] == []
        assert "prompt" in data["forbidden_keys_blocked"]

    @patch("httpx.AsyncClient.post")
    def test_audit_analytics_tracks_activity_without_pii(self, mock_post, client: TestClient):
        mock_post.return_value = mock_ollama_response("Hello PERSON_1!")

        # 1. Chat turn with PII
        chat_resp = client.post(
            "/chat",
            json={
                "session_id": "s_audit",
                "message": "My name is Rahul Sharma and email is rahul@test.com",
            },
        )
        assert chat_resp.status_code == 200

        # 2. Policy block (403)
        block_resp = client.post(
            "/chat",
            json={
                "session_id": "s_audit",
                "message": "Charge card 4111-1111-1111-1111 now.",
            },
        )
        assert block_resp.status_code == 403

        # 3. Document upload
        up_resp = client.post(
            "/upload",
            files={"file": ("memo.txt", b"PAN AADPE7873B for Priya Sharma.", "text/plain")},
            data={"session_id": "s_audit"},
        )
        assert up_resp.status_code == 200

        resp = client.get("/audit/analytics")
        assert resp.status_code == 200
        data = resp.json()

        assert data["total_prompts_scanned"] == 3
        assert data["total_pii_masked"] >= 3
        assert data["policy_blocks"] == 1
        assert data["avg_latency_ms"] >= 0
        assert len(data["recent_events"]) == 3

        entity_types = {item["entity_type"] for item in data["entity_breakdown"]}
        assert "PERSON" in entity_types
        assert "CREDIT_CARD" in entity_types

        # Strict Zero-PII check across serialized payload
        serialized = str(data)
        assert "Rahul Sharma" not in serialized
        assert "rahul@test.com" not in serialized
        assert "4111-1111-1111-1111" not in serialized
        assert "AADPE7873B" not in serialized
        for ev in data["recent_events"]:
            assert "prompt" not in ev
            assert "message" not in ev
            assert "text" not in ev



