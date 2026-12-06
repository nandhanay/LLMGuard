"""
gateway/main.py — FastAPI Privacy Gateway
============================================

Entry point for the LLM Privacy Gateway. Provides:
  - POST /chat       — Send a message through the privacy pipeline
  - POST /upload     — Upload a document for PII detection & sanitization
  - GET  /upload/download/{doc_id} — Download a sanitized document
  - GET  /health     — Health check (dependencies status)
  - DELETE /session   — Wipe a session's vault data

Pipeline:
  1. Detect PII (detector.py)
  2. Sanitize text with placeholders (transformer.py)
  3. Store mappings in session-isolated vault (vault.py)
  4. Send ONLY sanitized text to Ollama
  5. Restore placeholders in response (if safe)
  6. Return response to user

Never sends raw/unsanitized prompts to the LLM.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import time
import uuid
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional
from dotenv import load_dotenv

_REPO_ROOT = Path(__file__).resolve().parent.parent
_ENV_PATH = _REPO_ROOT / ".env"
if _ENV_PATH.is_file():
    load_dotenv(dotenv_path=_ENV_PATH, override=False)

import httpx
from fastapi import FastAPI, HTTPException, UploadFile, File, Form, Depends
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.sessions import SessionMiddleware
from fastapi.responses import PlainTextResponse, JSONResponse
from pydantic import BaseModel, Field

from gateway.detector import PIIDetector
from gateway.vault import PIIVault
from gateway.transformer import TextTransformer
from gateway.inspector import ResponseInspector
from gateway.audit import AuditLogger
from gateway.policy import PolicyEngine, PolicyAction
from gateway.document import (
    extract_text_with_meta,
    chunk_text,
    store_sanitized_doc,
    get_sanitized_doc,
    generate_doc_id,
    MAX_FILE_SIZE,
    ALLOWED_EXTENSIONS,
)
from gateway.auth import (
    auth_router,
    require_user,
    verify_doc_owner,
    record_doc_owner,
    User,
    is_auth_enabled,
    is_dev_login_enabled,
    is_google_configured,
    get_frontend_url,
    get_oauth_redirect_uri,
    get_auth_secret_key,
    check_google_reachability,
)
from gateway.chats import (
    chats_router,
    chat_store,
    get_max_conversations_per_user,
    get_max_messages_per_conversation,
)

# ── Logging (never logs PII) ─────────────────────────────────

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-7s | %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("gateway")

# ── Configuration ─────────────────────────────────────────────

OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.2:3b")
DB_PATH = Path("privacy_vault.db")
SCORE_THRESHOLD = 0.7
OLLAMA_TIMEOUT = 120.0  # seconds — LLM can be slow on CPU


def is_mock_llm_enabled() -> bool:
    """Return True when local mock-LLM mode is enabled via env var."""
    return os.getenv("LLMGUARD_MOCK_LLM", "").strip().lower() in ("1", "true", "yes")

# ── Conversation History (sanitized only) ─────────────────────
# In-memory store of sanitized messages per session.
# Only sanitized text is stored — never raw user input.
_session_histories: dict[str, list[dict[str, str]]] = {}
_legacy_session_to_conv: dict[tuple[str, str], str] = {}

MAX_HISTORY_TURNS = 20  # Keep last N messages per session


# ── Smart Mock LLM ───────────────────────────────────────────

def _generate_smart_mock_reply(sanitized_message: str) -> str:
    """
    Generate a realistic mock LLM response that uses placeholders naturally.
    This ensures the restore step works meaningfully during demos.
    """
    placeholders = re.findall(r'\b([A-Z][A-Z_]+_\d+)\b', sanitized_message)
    redacted = re.findall(r'\[REDACTED_[A-Z_]+\]', sanitized_message)

    persons = [p for p in placeholders if p.startswith('PERSON')]
    emails = [p for p in placeholders if p.startswith('EMAIL')]
    phones = [p for p in placeholders if p.startswith('PHONE')]
    pans = [p for p in placeholders if p.startswith('IN_PAN')]
    locations = [p for p in placeholders if p.startswith('LOCATION')]
    urls = [p for p in placeholders if p.startswith('URL')]
    aadhaar_redacted = [r for r in redacted if 'AADHAAR' in r]

    # No PII — give a general knowledge response
    if not placeholders and not redacted:
        return _general_knowledge_response(sanitized_message)

    # Build contextual response with placeholders
    parts: list[str] = []

    # Greeting
    if persons:
        parts.append(f"Hello {persons[0]}! Thank you for reaching out.")
    else:
        parts.append("Thank you for your message. I've processed your request securely.")

    # Context-specific body
    if pans and locations:
        parts.append(
            f"\n\nRegarding the tax query for PAN {pans[0]} in {locations[0]}: "
            f"I recommend visiting the Income Tax e-filing portal (incometax.gov.in) "
            f"to check the latest status. You can also visit the nearest "
            f"Income Tax office in {locations[0]} for in-person verification."
        )
        if persons:
            parts.append(
                f" The records will be updated under the name {persons[0]} "
                f"as registered with the PAN authority."
            )
    elif pans:
        parts.append(
            f"\n\nFor PAN {pans[0]}, I can confirm that verification requests "
            f"typically take 2-3 business days to process. Please ensure all "
            f"details match your registered information."
        )
    elif emails and phones:
        parts.append(
            f"\n\nI've noted your contact information. A confirmation will be "
            f"sent to {emails[0]}, and you may also receive an SMS verification "
            f"at {phones[0]}. Please allow 24-48 hours for processing."
        )
        if persons:
            parts.append(f" All correspondence will be addressed to {persons[0]}.")
    elif emails:
        parts.append(
            f"\n\nI'll send a detailed follow-up to {emails[0]}. "
            f"Please check your inbox (and spam folder) within 24 hours."
        )
    elif phones:
        parts.append(
            f"\n\nYour contact number {phones[0]} has been recorded. "
            f"Our support team will reach out to you within the next business day."
        )
    elif locations:
        parts.append(
            f"\n\nBased on the location {locations[0]}, I can suggest "
            f"relevant local services and resources available in that area. "
            f"Would you like me to provide more specific recommendations?"
        )
    elif persons and len(persons) >= 2:
        parts.append(
            f"\n\nI see this involves {persons[0]} and {persons[1]}. "
            f"I'll process this request ensuring privacy for all parties involved."
        )
    elif persons:
        parts.append(
            f"\n\nI've processed your request, {persons[0]}. "
            f"All personal information has been handled according to our privacy policy."
        )

    # Aadhaar warning
    if aadhaar_redacted:
        parts.append(
            "\n\n⚠️ Note: An Aadhaar number was detected in your message and has been "
            "permanently redacted as per our security policy. Aadhaar numbers are "
            "classified as ultra-sensitive and are never stored or transmitted."
        )

    parts.append("\n\nIs there anything else I can help you with?")

    return "".join(parts)


def _general_knowledge_response(message: str) -> str:
    """Generate mock responses for messages without PII."""
    msg = message.lower()

    if any(w in msg for w in ('tls', 'encryption', 'ssl', 'https')):
        return (
            "TLS (Transport Layer Security) is a cryptographic protocol that secures "
            "communication over computer networks. It works through a handshake process:\n\n"
            "1. **Client Hello**: The client sends supported cipher suites and a random number\n"
            "2. **Server Hello**: The server selects a cipher suite and sends its certificate\n"
            "3. **Key Exchange**: Both parties derive a shared session key using asymmetric cryptography\n"
            "4. **Secure Channel**: All subsequent data is encrypted with the symmetric session key\n\n"
            "TLS 1.3 (the latest version) reduced the handshake to just one round trip, "
            "improving both security and performance."
        )

    if any(w in msg for w in ('privacy', 'pii', 'personal data', 'gdpr', 'dpdp')):
        return (
            "Personal Identifiable Information (PII) includes any data that can directly "
            "or indirectly identify an individual. Common categories include:\n\n"
            "• **Direct identifiers**: Names, email addresses, phone numbers, government IDs\n"
            "• **Quasi-identifiers**: Date of birth, zip code, gender (can re-identify when combined)\n"
            "• **Sensitive data**: Medical records, financial information, biometrics\n\n"
            "Key privacy regulations:\n"
            "- **GDPR** (EU): Requires consent, data minimization, and right to erasure\n"
            "- **DPDP Act** (India): Governs digital personal data with consent-based processing\n"
            "- **CCPA** (California): Gives consumers the right to know and delete their data\n\n"
            "Organizations should implement privacy-by-design principles including "
            "encryption, access controls, and data anonymization."
        )

    if any(w in msg for w in ('hello', 'hi ', 'hey', 'greetings')):
        return (
            "Hello! 👋 I'm your privacy-aware AI assistant, powered by the LLMGuard "
            "Privacy Gateway.\n\n"
            "Here's what makes me special:\n"
            "• All messages are scanned for sensitive information before I see them\n"
            "• Personal data like names, emails, and IDs are replaced with safe placeholders\n"
            "• I never see your actual personal information — only anonymized versions\n"
            "• My responses have placeholders restored so you see natural language\n\n"
            "Try sending a message with personal details to see the privacy pipeline in action!"
        )

    if any(w in msg for w in ('how', 'work', 'pipeline', 'process', 'explain')):
        return (
            "Great question! Here's how the LLMGuard privacy pipeline works:\n\n"
            "**Step 1 — Detection**: Your message is scanned using Microsoft Presidio "
            "with custom recognizers for Indian PII (PAN, Aadhaar, +91 phones)\n\n"
            "**Step 2 — Policy Check**: Each detected entity is evaluated against the "
            "privacy policy (ALLOW / PSEUDONYMIZE / GENERALIZE / REDACT / BLOCK)\n\n"
            "**Step 3 — Sanitization**: PII is replaced with consistent placeholders "
            "(e.g., 'Rahul Sharma' → 'PERSON_1') stored in a secure vault\n\n"
            "**Step 4 — LLM Processing**: Only the sanitized text reaches the AI model\n\n"
            "**Step 5 — Response Inspection**: The AI's reply is checked for placeholder "
            "integrity and newly generated PII\n\n"
            "**Step 6 — Restoration**: Valid placeholders are replaced back with original "
            "values before showing you the response\n\n"
            "The result: You have a natural conversation while your data stays private! 🔒"
        )

    return (
        "Thank you for your message! I've processed it through the LLMGuard privacy "
        "pipeline.\n\n"
        "As a privacy-aware assistant, I can help you with:\n"
        "• General knowledge questions\n"
        "• Information about privacy and data protection\n"
        "• Processing requests that contain sensitive information securely\n"
        "• Document analysis with PII detection and masking\n\n"
        "Feel free to try sending a message with personal details (names, emails, "
        "phone numbers, PAN numbers) to see the privacy protection in action!"
    )


def _generate_document_qa_reply(sanitized_text: str, question: str) -> str:
    """Generate a mock response for document Q&A using placeholders (later restored)."""
    placeholders = list(dict.fromkeys(re.findall(r'\b([A-Z][A-Z_]+_\d+)\b', sanitized_text)))
    redacted = re.findall(r'\[REDACTED_[A-Z_]+\]', sanitized_text)

    persons = [p for p in placeholders if p.startswith('PERSON')]
    emails = [p for p in placeholders if p.startswith('EMAIL')]
    phones = [p for p in placeholders if p.startswith('PHONE')]
    pans = [p for p in placeholders if p.startswith('IN_PAN')]
    locations = [p for p in placeholders if p.startswith('LOCATION')]

    parts = [f"Regarding your question (\"{question.strip()}\"), here is what I found in the sanitized document:\n\n"]

    if persons:
        parts.append(f"• **People referenced**: {', '.join(persons[:6])}\n")
    if emails:
        parts.append(f"• **Email contacts**: {', '.join(emails[:4])}\n")
    if phones:
        parts.append(f"• **Phone contacts**: {', '.join(phones[:4])}\n")
    if pans:
        parts.append(f"• **PAN numbers**: {', '.join(pans[:3])}\n")
    if locations:
        parts.append(f"• **Locations**: {', '.join(locations[:4])}\n")
    if redacted:
        parts.append(f"• **Permanently redacted**: {len(redacted)} ultra-sensitive item(s) ({', '.join(dict.fromkeys(redacted))})\n")

    if not placeholders and not redacted:
        parts.append("No sensitive placeholders were present in this document. ")
    else:
        parts.append(
            "\nAll sensitive entities above were masked before reaching the LLM and "
            "safely restored in this response for you."
        )

    return "".join(parts)


# ── Request / Response Models ─────────────────────────────────

class ChatRequest(BaseModel):
    session_id: str = Field(..., min_length=1, max_length=128,
                            description="Session identifier")
    message: str = Field(..., min_length=1, max_length=10000,
                         description="User message")
    conversation_id: Optional[str] = Field(None, description="Optional conversation identifier")


class ChatResponse(BaseModel):
    session_id: str
    reply: str
    sanitized_prompt: Optional[str] = None
    pii_detected: bool
    entities_found: int
    entity_types: dict[str, int] = {}
    inspection_safe: bool = True
    processing_time_ms: float
    conversation_id: Optional[str] = None


class UploadResponse(BaseModel):
    session_id: str
    doc_id: str
    filename: str
    original_length: int
    page_count: Optional[int] = None
    chunks_count: int = 1
    sanitized_preview: str
    sanitized_text: str
    sanitized_question: Optional[str] = None
    question_entities_found: int = 0
    question_entity_counts: dict[str, int] = {}
    download_url: str
    entities_found: int
    entities_replaced: int
    entity_counts: dict[str, int]
    had_pii: bool
    processing_time_ms: float
    answer: Optional[str] = None


class DocQuestionRequest(BaseModel):
    question: str = Field(..., min_length=1, max_length=2000)


class DocQuestionResponse(BaseModel):
    doc_id: str
    session_id: str
    answer: str
    processing_time_ms: float


class HealthResponse(BaseModel):
    status: str
    ollama_reachable: bool
    ollama_model: str
    vault_initialized: bool
    detector_ready: bool
    mock_mode: bool = False


class SessionDeleteResponse(BaseModel):
    session_id: str
    mappings_deleted: int
    history_cleared: bool


class EntityBreakdownItem(BaseModel):
    entity_type: str
    count: int
    percentage: float


class AuditAnalyticsResponse(BaseModel):
    total_prompts_scanned: int
    total_pii_masked: int
    total_entities_detected: int
    policy_blocks: int
    avg_latency_ms: float
    entity_breakdown: list[EntityBreakdownItem]
    recent_events: list[dict[str, Any]]
    total_log_entries: int
    forbidden_keys_blocked: list[str]
    benchmark_summary: Optional[dict[str, Any]] = None


# ── Application Lifespan ──────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    """Initialize and clean up shared resources."""
    logger.info("Initializing Privacy Gateway...")

    # Initialize components
    app.state.policy = PolicyEngine("policies/default.yaml")
    app.state.detector = PIIDetector(score_threshold=SCORE_THRESHOLD)
    app.state.vault = PIIVault(str(DB_PATH))
    app.state.transformer = TextTransformer(
        detector=app.state.detector,
        vault=app.state.vault,
        policy=app.state.policy,
    )
    app.state.inspector = ResponseInspector(
        app.state.detector, app.state.vault
    )
    app.state.audit_logger = AuditLogger()
    app.state.http_client = httpx.AsyncClient(
        base_url=OLLAMA_BASE_URL,
        timeout=OLLAMA_TIMEOUT,
    )

    mock_status = " (MOCK MODE)" if is_mock_llm_enabled() else ""
    logger.info("Detector ready (threshold=%.2f)", SCORE_THRESHOLD)
    logger.info("Vault initialized at %s", DB_PATH)
    logger.info("Ollama target: %s (model=%s)%s", OLLAMA_BASE_URL, OLLAMA_MODEL, mock_status)

    auth_on = is_auth_enabled()
    dev_on = is_dev_login_enabled()
    google_ok = is_google_configured()
    frontend_url = get_frontend_url()
    redirect_uri = get_oauth_redirect_uri()
    logger.info(
        "Auth config: auth_enabled=%s, dev_login=%s, google_configured=%s, frontend_url=%s, redirect_uri=%s",
        auth_on,
        dev_on,
        google_ok,
        frontend_url,
        redirect_uri,
    )
    if auth_on and not google_ok and not dev_on:
        logger.error(
            "Authentication is ENABLED but neither Google OAuth credentials (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET) nor LLMGUARD_DEV_LOGIN are configured!"
        )
    elif auth_on and google_ok:
        await check_google_reachability()

    logger.info("Privacy Gateway started.")

    yield

    # Cleanup
    logger.info("Shutting down...")
    await app.state.http_client.aclose()
    app.state.vault.close()
    logger.info("Shutdown complete.")


# ── FastAPI App ───────────────────────────────────────────────

app = FastAPI(
    title="LLMGuard Privacy Gateway",
    description="Privacy-aware proxy for LLM interactions with PII detection and sanitization.",
    version="0.2.0",
    lifespan=lifespan,
)

cors_origins = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
]
if get_frontend_url() not in cors_origins:
    cors_origins.append(get_frontend_url())

app.add_middleware(
    SessionMiddleware,
    secret_key=get_auth_secret_key(),
    session_cookie="oauth_state",
    same_site="lax",
    https_only=False,
    max_age=600,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth_router, prefix="/auth", tags=["auth"])
app.include_router(chats_router, prefix="/conversations", tags=["conversations"])


# ── POST /chat ────────────────────────────────────────────────

@app.post("/chat", response_model=ChatResponse)
async def chat(request: ChatRequest, user: User = Depends(require_user)):
    """
    Process a user message through the privacy pipeline.

    1. Resolve or create conversation (with per-user limits & ownership)
    2. Scope session identifier per user and conversation
    3. Detect PII and sanitize message
    4. Auto-title new conversations from sanitized prompt
    5. Send sanitized text to Ollama (or smart mock)
    6. Restore placeholders in response & inspect
    7. Persist messages in chat store
    8. Return response with conversation_id
    """
    t_start = time.perf_counter()

    transformer: TextTransformer = app.state.transformer
    http_client: httpx.AsyncClient = app.state.http_client

    raw_message = request.message
    conversation_id = request.conversation_id
    is_new_conversation = False

    if conversation_id:
        conv = chat_store.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        if conv["user_id"] != user.id:
            raise HTTPException(status_code=403, detail="Access denied")
        if is_auth_enabled():
            msg_limit = get_max_messages_per_conversation()
            if chat_store.count_messages(conversation_id) >= msg_limit:
                return JSONResponse(
                    status_code=409,
                    content={
                        "error": "message_limit_reached",
                        "limit": msg_limit,
                        "detail": {"error": "message_limit_reached", "limit": msg_limit},
                    },
                )
    else:
        if is_auth_enabled():
            conv_limit = get_max_conversations_per_user()
            if chat_store.count_conversations(user.id) >= conv_limit:
                return JSONResponse(
                    status_code=409,
                    content={
                        "error": "chat_limit_reached",
                        "limit": conv_limit,
                        "detail": {"error": "chat_limit_reached", "limit": conv_limit},
                    },
                )
        is_new_conversation = True
        conversation_id = str(uuid.uuid4())
        conv_key = (user.id, request.session_id)
        _legacy_session_to_conv[conv_key] = conversation_id

    # Scope the placeholder vault/session id per user AND conversation
    scoped_session_id = f"{user.id}:{conversation_id}"

    # ── Step 1: Detect PII & Policy Evaluation ─────────────────
    turn_number = len(_session_histories.get(scoped_session_id, [])) // 2 + 1

    detector: PIIDetector = app.state.detector
    policy: PolicyEngine = getattr(app.state, "policy", None) or PolicyEngine("policies/default.yaml")

    initial_detections = detector.detect(raw_message)
    decision = policy.evaluate(initial_detections)

    if decision.is_blocked:
        logger.warning("session=%s turn=%d BLOCKED: %s", scoped_session_id, turn_number, decision.block_reason)
        audit_logger = getattr(app.state, "audit_logger", None)
        if audit_logger:
            blocked_counts: dict[str, int] = {}
            for d in initial_detections:
                blocked_counts[d.entity_type] = blocked_counts.get(d.entity_type, 0) + 1
            audit_logger.log_event(
                event_type="request_blocked",
                session_id=scoped_session_id,
                data={
                    "turn": turn_number,
                    "entities_found": len(initial_detections),
                    "entity_types": blocked_counts,
                    "processing_time_ms": round((time.perf_counter() - t_start) * 1000, 1),
                    "is_safe": False,
                },
            )
        raise HTTPException(status_code=403, detail=decision.block_reason)

    # ── Step 2: Sanitize Message ──────────────────────────────
    sanitization = transformer.sanitize(
        text=raw_message,
        session_id=scoped_session_id,
        turn_number=turn_number,
    )

    sanitized_message = sanitization.sanitized_text

    # Auto-title newly created conversation from first ~40 chars of sanitized text
    if is_new_conversation:
        auto_title = sanitized_message[:40].strip() or "New chat"
        chat_store.create_conversation(user_id=user.id, title=auto_title, conv_id=conversation_id)

    # Log audit-safe summary (never raw PII)
    audit = sanitization.get_audit_summary()
    logger.info(
        "session=%s turn=%d entities=%d types=%s",
        scoped_session_id, turn_number, audit["entities_found"], audit["entity_types"],
    )

    # ── Step 3: Build conversation history (sanitized only) ───
    if not is_auth_enabled() and not request.conversation_id and request.session_id in _session_histories:
        history = _session_histories[request.session_id]
    else:
        if scoped_session_id not in _session_histories:
            if request.conversation_id:
                past_msgs = chat_store.get_messages(conversation_id)
                _session_histories[scoped_session_id] = [
                    {"role": m["role"], "content": m["sanitized_content"] or m["content"]}
                    for m in past_msgs
                ]
            else:
                _session_histories[scoped_session_id] = []
        history = _session_histories[scoped_session_id]

    # Add sanitized user message to history
    history.append({"role": "user", "content": sanitized_message})

    # Keep legacy session_id key mapped in _session_histories for compatibility with tests
    if request.session_id:
        _session_histories[request.session_id] = history

    # Trim history to max turns
    if len(history) > MAX_HISTORY_TURNS:
        history[:] = history[-MAX_HISTORY_TURNS:]

    # ── Step 4: Send to Ollama (or smart mock) ──────────────
    if is_mock_llm_enabled():
        llm_reply = _generate_smart_mock_reply(sanitized_message)
    else:
        ollama_payload = {
            "model": OLLAMA_MODEL,
            "messages": list(history),  # Only sanitized messages
            "stream": False,
        }

        try:
            response = await http_client.post(
                "/api/chat",
                json=ollama_payload,
            )
            response.raise_for_status()
            ollama_data = response.json()
        except asyncio.CancelledError:
            if (
                history
                and history[-1].get("role") == "user"
                and history[-1].get("content") == sanitized_message
            ):
                history.pop()
            logger.info(
                "session=%s turn=%d cancelled by client",
                scoped_session_id,
                turn_number,
            )
            raise
        except httpx.ConnectError:
            raise HTTPException(
                status_code=503,
                detail="Cannot connect to Ollama. Is it running at "
                       f"{OLLAMA_BASE_URL}?",
            )
        except httpx.TimeoutException:
            raise HTTPException(
                status_code=504,
                detail=f"Ollama did not respond within {OLLAMA_TIMEOUT}s.",
            )
        except httpx.HTTPStatusError as e:
            raise HTTPException(
                status_code=502,
                detail=f"Ollama returned error: {e.response.status_code}",
            )

        llm_reply = ollama_data.get("message", {}).get("content", "")

    # Store sanitized assistant response in history
    history.append({"role": "assistant", "content": llm_reply})

    # ── Step 5: Inspect response & restore placeholders ────────
    inspector: Optional[ResponseInspector] = getattr(app.state, "inspector", None)
    if inspector:
        inspection = inspector.inspect(llm_reply, session_id=scoped_session_id)
        restored_reply = transformer.restore(
            llm_reply,
            session_id=scoped_session_id,
            placeholders_to_restore=inspection.safe_placeholders_to_restore,
        )
    else:
        restored_reply = transformer.restore(llm_reply, session_id=scoped_session_id)
        inspection = None

    # ── Step 6: Log audit event (safe, no raw PII) ────────────
    elapsed_ms = (time.perf_counter() - t_start) * 1000

    audit_logger: Optional[AuditLogger] = getattr(app.state, "audit_logger", None)
    if audit_logger:
        audit_logger.log_event(
            event_type="chat_turn",
            session_id=scoped_session_id,
            data={
                "turn": turn_number,
                "entities_found": sanitization.entities_found,
                "entities_replaced": sanitization.entities_replaced,
                "entity_types": audit["entity_types"],
                "processing_time_ms": round(elapsed_ms, 1),
                "is_safe": inspection.is_safe if inspection else True,
            },
        )

    # ── Step 7: Persist Messages in Chat History Store ────────
    chat_store.add_message(
        conv_id=conversation_id,
        role="user",
        content=raw_message,
        sanitized_content=sanitized_message,
    )
    chat_store.add_message(
        conv_id=conversation_id,
        role="assistant",
        content=restored_reply,
        sanitized_content=llm_reply,
    )

    # ── Step 8: Return response ───────────────────────────────
    logger.info(
        "session=%s turn=%d completed in %.0fms",
        scoped_session_id, turn_number, elapsed_ms,
    )

    return ChatResponse(
        session_id=request.session_id,
        conversation_id=conversation_id,
        reply=restored_reply,
        sanitized_prompt=sanitized_message,
        pii_detected=sanitization.had_pii,
        entities_found=sanitization.entities_found,
        entity_types=audit["entity_types"],
        inspection_safe=inspection.is_safe if inspection else True,
        processing_time_ms=round(elapsed_ms, 1),
    )


async def _answer_document_question(
    sanitized_text: str,
    chunks: list[str],
    sanitized_question: str,
    session_id: str,
) -> tuple[str, str]:
    """
    Answer a sanitized question over already-sanitized document chunks and restore placeholders.
    Returns (restored_answer, raw_llm_answer_with_placeholders).
    """
    transformer: TextTransformer = app.state.transformer
    inspector: Optional[ResponseInspector] = getattr(app.state, "inspector", None)

    if is_mock_llm_enabled():
        raw_answer = _generate_document_qa_reply(sanitized_text, sanitized_question)
    else:
        http_client: httpx.AsyncClient = app.state.http_client
        # Keep context compact for 3B models: summarize chunks if long, else use first chunk
        if len(chunks) == 1:
            context_text = chunks[0]
        else:
            summaries: list[str] = []
            for idx, chunk in enumerate(chunks[:4], start=1):
                try:
                    sum_resp = await http_client.post(
                        "/api/chat",
                        json={
                            "model": OLLAMA_MODEL,
                            "messages": [
                                {
                                    "role": "system",
                                    "content": (
                                        "Summarize the key facts from this sanitized document "
                                        "section in 3-4 concise bullet points. Preserve all "
                                        "placeholders like PERSON_1, IN_PAN_1 exactly as written."
                                    ),
                                },
                                {"role": "user", "content": f"Section {idx}:\n{chunk}"},
                            ],
                            "stream": False,
                        },
                    )
                    sum_resp.raise_for_status()
                    summaries.append(sum_resp.json().get("message", {}).get("content", ""))
                except Exception as e:
                    logger.warning("Chunk %d summarization failed, falling back: %s", idx, e)
                    summaries.append(chunk[:700])
            context_text = "\n\n".join(s for s in summaries if s)[:3500]

        qa_messages = [
            {
                "role": "system",
                "content": (
                    "You are analyzing a document. All personal information has been "
                    "replaced with placeholders (like PERSON_1, EMAIL_ADDRESS_1) for privacy. "
                    "Keep placeholders verbatim in your answer when referring to those entities."
                ),
            },
            {
                "role": "user",
                "content": f"Document content:\n{context_text}\n\nQuestion: {sanitized_question}",
            },
        ]
        try:
            response = await http_client.post(
                "/api/chat",
                json={"model": OLLAMA_MODEL, "messages": qa_messages, "stream": False},
            )
            response.raise_for_status()
            raw_answer = response.json().get("message", {}).get("content", "")
        except httpx.ConnectError:
            raise HTTPException(
                status_code=503,
                detail=f"Cannot connect to Ollama. Is it running at {OLLAMA_BASE_URL}?",
            )
        except httpx.TimeoutException:
            raise HTTPException(
                status_code=504,
                detail=f"Ollama did not respond within {OLLAMA_TIMEOUT}s.",
            )
        except httpx.HTTPStatusError as e:
            raise HTTPException(
                status_code=502,
                detail=f"Ollama returned error: {e.response.status_code}",
            )

    if inspector:
        inspection = inspector.inspect(raw_answer, session_id=session_id)
        restored = transformer.restore(
            raw_answer,
            session_id=session_id,
            placeholders_to_restore=inspection.safe_placeholders_to_restore,
        )
    else:
        restored = transformer.restore(raw_answer, session_id=session_id)

    return restored, raw_answer


# ── POST /upload ──────────────────────────────────────────────

@app.post("/upload", response_model=UploadResponse)
async def upload_document(
    file: UploadFile = File(...),
    session_id: str = Form(default="session-1"),
    question: str = Form(default=""),
    analyze: bool = Form(default=False),
    user: User = Depends(require_user),
):
    """
    Upload a document (PDF, DOCX, TXT) for PII detection and sanitization.

    1. Validate file type, size, and PDF page limit
    2. Extract full text from document
    3. Detect and sanitize full text first (avoids splitting names/PANs across chunks)
    4. Chunk sanitized text cleanly for small-context LLMs
    5. Store sanitized version for preview and download
    6. Optionally answer a question over sanitized chunks and restore reply
    """
    t_start = time.perf_counter()

    # ── Validate file ─────────────────────────────────────────
    filename = file.filename or "unknown.txt"
    suffix = Path(filename).suffix.lower()

    if suffix not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type: '{suffix}'. Accepted: {', '.join(sorted(ALLOWED_EXTENSIONS))}",
        )

    file_bytes = await file.read()

    if len(file_bytes) > MAX_FILE_SIZE:
        raise HTTPException(
            status_code=400,
            detail=f"File too large ({len(file_bytes) / 1024 / 1024:.1f} MB). Maximum: 5 MB.",
        )

    if len(file_bytes) == 0:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    # ── Extract text ──────────────────────────────────────────
    try:
        raw_text, page_count = extract_text_with_meta(file_bytes, filename)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error("Text extraction failed for %s: %s", filename, e)
        raise HTTPException(
            status_code=500,
            detail=f"Failed to extract text from '{filename}': {str(e)}",
        )

    # ── Sanitize full text first, then chunk ──────────────────
    transformer: TextTransformer = app.state.transformer

    sanitization = transformer.sanitize(
        text=raw_text,
        session_id=session_id,
        turn_number=0,  # Document uploads use turn 0
    )

    chunks = chunk_text(sanitization.sanitized_text)

    # Build entity counts
    entity_counts: dict[str, int] = {}
    for r in sanitization.replacements:
        entity_counts[r.entity_type] = entity_counts.get(r.entity_type, 0) + 1

    # ── Store for download ────────────────────────────────────
    doc_id = generate_doc_id()
    store_sanitized_doc(
        doc_id=doc_id,
        filename=filename,
        original_text=raw_text,
        sanitized_text=sanitization.sanitized_text,
        entities_found=sanitization.entities_found,
        entities_replaced=sanitization.entities_replaced,
        entity_counts=entity_counts,
        had_pii=sanitization.had_pii,
        session_id=session_id,
        page_count=page_count,
        chunks_count=len(chunks),
    )
    record_doc_owner(doc_id, user)

    # ── Optional Chat Message Sanitization + Policy Check ─────
    detector: PIIDetector = app.state.detector
    policy: PolicyEngine = getattr(app.state, "policy", None) or PolicyEngine("policies/default.yaml")
    turn_number = len(_session_histories.get(session_id, [])) // 2 + 1

    raw_question = question.strip()
    sanitized_question: Optional[str] = None
    question_entities_found = 0
    question_entity_counts: dict[str, int] = {}

    if raw_question:
        q_detections = detector.detect(raw_question)
        q_decision = policy.evaluate(q_detections)
        if q_decision.is_blocked:
            audit_logger = getattr(app.state, "audit_logger", None)
            if audit_logger:
                q_blocked_counts: dict[str, int] = {}
                for d in q_detections:
                    q_blocked_counts[d.entity_type] = q_blocked_counts.get(d.entity_type, 0) + 1
                audit_logger.log_event(
                    event_type="request_blocked",
                    session_id=session_id,
                    data={
                        "user_id": user.id,
                        "turn": turn_number,
                        "entities_found": len(q_detections),
                        "entity_types": q_blocked_counts,
                        "processing_time_ms": round((time.perf_counter() - t_start) * 1000, 1),
                        "is_safe": False,
                    },
                )
            raise HTTPException(status_code=403, detail=q_decision.block_reason)

        q_sanitization = transformer.sanitize(
            text=raw_question,
            session_id=session_id,
            turn_number=turn_number,
        )
        sanitized_question = q_sanitization.sanitized_text
        question_entities_found = q_sanitization.entities_found
        question_entity_counts = q_sanitization.get_audit_summary()["entity_types"]

    # ── Q&A / Analysis over Sanitized Document ────────────────
    answer = None
    if raw_question or analyze:
        effective_question = (
            sanitized_question
            if sanitized_question
            else "Analyze and summarize this document, highlighting key details and entities."
        )
        answer, raw_answer = await _answer_document_question(
            sanitized_text=sanitization.sanitized_text,
            chunks=chunks,
            sanitized_question=effective_question,
            session_id=session_id,
        )

        # Store sanitized doc context + Q&A in session history for follow-up chat turns
        if session_id not in _session_histories:
            _session_histories[session_id] = []
        history = _session_histories[session_id]
        doc_context_snippet = sanitization.sanitized_text[:2500]
        history.append({
            "role": "user",
            "content": (
                f"[Uploaded sanitized document: {filename}]\n"
                f"{doc_context_snippet}\n\n"
                f"User request: {effective_question}"
            ),
        })
        history.append({"role": "assistant", "content": raw_answer})
        if len(history) > MAX_HISTORY_TURNS:
            history[:] = history[-MAX_HISTORY_TURNS:]

    # ── Audit ─────────────────────────────────────────────────
    elapsed_ms = (time.perf_counter() - t_start) * 1000

    audit_logger: Optional[AuditLogger] = getattr(app.state, "audit_logger", None)
    if audit_logger:
        audit_logger.log_event(
            event_type="document_upload",
            session_id=session_id,
            data={
                "user_id": user.id,
                "doc_id": doc_id,
                "filename_ext": suffix,
                "original_length": len(raw_text),
                "entities_found": sanitization.entities_found,
                "entities_replaced": sanitization.entities_replaced,
                "entity_types": entity_counts,
                "processing_time_ms": round(elapsed_ms, 1),
            },
        )

    logger.info(
        "session=%s doc=%s file=%s entities=%d chunks=%d time=%.0fms",
        session_id, doc_id, filename, sanitization.entities_found, len(chunks), elapsed_ms,
    )

    # Sanitized preview (first 600 chars)
    preview = sanitization.sanitized_text[:600]
    if len(sanitization.sanitized_text) > 600:
        preview += "..."

    return UploadResponse(
        session_id=session_id,
        doc_id=doc_id,
        filename=filename,
        original_length=len(raw_text),
        page_count=page_count,
        chunks_count=len(chunks),
        sanitized_preview=preview,
        sanitized_text=sanitization.sanitized_text,
        sanitized_question=sanitized_question,
        question_entities_found=question_entities_found,
        question_entity_counts=question_entity_counts,
        download_url=f"/upload/download/{doc_id}",
        entities_found=sanitization.entities_found,
        entities_replaced=sanitization.entities_replaced,
        entity_counts=entity_counts,
        had_pii=sanitization.had_pii,
        processing_time_ms=round(elapsed_ms, 1),
        answer=answer,
    )


# ── POST /upload/{doc_id}/ask ─────────────────────────────────

@app.post("/upload/{doc_id}/ask", response_model=DocQuestionResponse)
async def ask_uploaded_document(doc_id: str, request: DocQuestionRequest, user: User = Depends(require_user)):
    """Ask a follow-up question about an already-uploaded sanitized document."""
    t_start = time.perf_counter()
    doc = get_sanitized_doc(doc_id)
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Document '{doc_id}' not found.")
    verify_doc_owner(doc_id, user)

    transformer: TextTransformer = app.state.transformer
    q_san = transformer.sanitize(request.question.strip(), session_id=doc.session_id, turn_number=0)

    chunks = chunk_text(doc.sanitized_text)
    answer, _ = await _answer_document_question(
        sanitized_text=doc.sanitized_text,
        chunks=chunks,
        sanitized_question=q_san.sanitized_text,
        session_id=doc.session_id,
    )
    elapsed_ms = (time.perf_counter() - t_start) * 1000

    audit_logger: Optional[AuditLogger] = getattr(app.state, "audit_logger", None)
    if audit_logger:
        q_summary = q_san.get_audit_summary()
        audit_logger.log_event(
            event_type="document_question",
            session_id=doc.session_id,
            data={
                "user_id": user.id,
                "doc_id": doc.doc_id,
                "entities_found": q_san.entities_found,
                "entities_replaced": q_san.entities_replaced,
                "entity_types": q_summary["entity_types"],
                "processing_time_ms": round(elapsed_ms, 1),
                "is_safe": True,
            },
        )

    return DocQuestionResponse(
        doc_id=doc.doc_id,
        session_id=doc.session_id,
        answer=answer,
        processing_time_ms=round(elapsed_ms, 1),
    )


# ── GET /upload/download/{doc_id} ─────────────────────────────

@app.get("/upload/download/{doc_id}")
async def download_sanitized_document(doc_id: str, user: User = Depends(require_user)):
    """Download the sanitized version of a previously uploaded document."""
    doc = get_sanitized_doc(doc_id)
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Document '{doc_id}' not found.")
    verify_doc_owner(doc_id, user)

    # Return as plain text with download headers
    safe_name = Path(doc.filename).stem + "_sanitized.txt"
    return PlainTextResponse(
        content=doc.sanitized_text,
        headers={
            "Content-Disposition": f'attachment; filename="{safe_name}"',
        },
    )


# ── GET /upload/preview/{doc_id} ──────────────────────────────

@app.get("/upload/preview/{doc_id}")
async def preview_sanitized_document(doc_id: str, user: User = Depends(require_user)):
    """Get the full sanitized text of an uploaded document."""
    doc = get_sanitized_doc(doc_id)
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Document '{doc_id}' not found.")
    verify_doc_owner(doc_id, user)

    return {
        "doc_id": doc.doc_id,
        "filename": doc.filename,
        "sanitized_text": doc.sanitized_text,
        "entities_found": doc.entities_found,
        "entity_counts": doc.entity_counts,
    }


# ── GET /health ───────────────────────────────────────────────

@app.get("/health", response_model=HealthResponse)
async def health():
    """Check the status of all dependencies."""
    mock_mode = is_mock_llm_enabled()

    if mock_mode:
        return HealthResponse(
            status="ok",
            ollama_reachable=True,
            ollama_model=f"{OLLAMA_MODEL} (smart mock)",
            vault_initialized=True,
            detector_ready=True,
            mock_mode=True,
        )

    http_client: httpx.AsyncClient = app.state.http_client

    # Check Ollama
    ollama_ok = False
    try:
        resp = await http_client.get("/api/tags", timeout=5.0)
        ollama_ok = resp.status_code == 200
    except Exception:
        pass

    return HealthResponse(
        status="ok" if ollama_ok else "degraded",
        ollama_reachable=ollama_ok,
        ollama_model=OLLAMA_MODEL,
        vault_initialized=True,
        detector_ready=True,
        mock_mode=False,
    )


# ── DELETE /session ───────────────────────────────────────────

@app.delete("/session/{session_id}", response_model=SessionDeleteResponse)
async def delete_session(session_id: str):
    """Delete all vault mappings and conversation history for a session."""
    vault: PIIVault = app.state.vault

    deleted = vault.delete_session(session_id)
    history_existed = session_id in _session_histories
    _session_histories.pop(session_id, None)

    for key in list(_legacy_session_to_conv.keys()):
        if key[1] == session_id:
            cid = _legacy_session_to_conv.pop(key, None)
            if cid:
                scoped_id = f"{key[0]}:{cid}"
                deleted += vault.delete_session(scoped_id)
                if scoped_id in _session_histories:
                    history_existed = True
                    _session_histories.pop(scoped_id, None)

    logger.info("session=%s deleted mappings=%d history=%s",
                session_id, deleted, history_existed)

    return SessionDeleteResponse(
        session_id=session_id,
        mappings_deleted=deleted,
        history_cleared=history_existed,
    )


# ── GET /audit/analytics ──────────────────────────────────────

def _load_eval_benchmark_summary() -> Optional[dict[str, Any]]:
    """Read summary metrics from data/evaluation_report.json if present."""
    report_path = _REPO_ROOT / "data" / "evaluation_report.json"
    if not report_path.is_file():
        return None
    try:
        with open(report_path, "r", encoding="utf-8") as f:
            raw = json.load(f)
        leakage = raw.get("leakage", {})
        consistency = raw.get("consistency", {})
        latency = raw.get("latency", {})
        detection = raw.get("detection", {})
        return {
            "dataset": raw.get("dataset"),
            "conversations_evaluated": raw.get("conversations_evaluated"),
            "total_turns": raw.get("total_turns"),
            "leakage_rate": leakage.get("leakage_rate"),
            "leaked_entities": leakage.get("leaked_entities"),
            "total_entities": leakage.get("total_entities"),
            "consistency_rate": consistency.get("consistency_rate"),
            "mean_ms": latency.get("mean_ms"),
            "p50_ms": latency.get("p50_ms"),
            "p95_ms": latency.get("p95_ms"),
            "per_entity_type": detection.get("per_entity_type", {}),
        }
    except Exception as e:
        logger.warning("Could not parse evaluation_report.json: %s", e)
        return None


@app.get("/audit/analytics", response_model=AuditAnalyticsResponse)
async def get_audit_analytics(
    limit: int = 50,
    user: User = Depends(require_user),
):
    """
    Return aggregated zero-PII security analytics and recent audit log entries.
    """
    clamped_limit = max(1, min(limit, 200))
    audit_logger: AuditLogger = getattr(app.state, "audit_logger", None) or AuditLogger()
    session_prefix = f"{user.id}:" if is_auth_enabled() else None

    analytics = audit_logger.get_analytics(
        limit=clamped_limit,
        session_prefix=session_prefix,
        user_id=user.id if is_auth_enabled() else None,
    )
    analytics["benchmark_summary"] = _load_eval_benchmark_summary()
    return AuditAnalyticsResponse(**analytics)
