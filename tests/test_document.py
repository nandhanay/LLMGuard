"""
tests/test_document.py — Unit Tests for Document Extraction & Smart Mock
=========================================================================

Tests TXT/DOCX extraction, PDF page limits, post-sanitization chunking,
and smart mock LLM placeholder round-trips.
"""

import io
import docx
import pytest

from gateway.document import (
    chunk_text,
    extract_text_with_meta,
    generate_doc_id,
    get_sanitized_doc,
    store_sanitized_doc,
)
from gateway.main import _generate_document_qa_reply, _generate_smart_mock_reply


class TestDocumentExtraction:
    """Test TXT and DOCX extraction plus validation."""

    def test_extract_txt_utf8(self):
        text, pages = extract_text_with_meta(b"Hello Rahul Sharma", "notes.txt")
        assert text == "Hello Rahul Sharma"
        assert pages is None

    def test_extract_docx(self):
        doc = docx.Document()
        doc.add_paragraph("Tenant: Priya Sharma")
        doc.add_paragraph("PAN: BSRPS1234K")
        buf = io.BytesIO()
        doc.save(buf)

        text, pages = extract_text_with_meta(buf.getvalue(), "lease.docx")
        assert "Priya Sharma" in text
        assert "BSRPS1234K" in text
        assert pages is None

    def test_unsupported_extension_raises(self):
        with pytest.raises(ValueError, match="Unsupported file type"):
            extract_text_with_meta(b"data", "malware.exe")

    def test_empty_txt_raises(self):
        with pytest.raises(ValueError, match="empty"):
            extract_text_with_meta(b"   \n  ", "blank.txt")


class TestChunkingAndStorage:
    """Test post-sanitization chunking and in-memory doc store."""

    def test_chunk_text_short(self):
        chunks = chunk_text("Hello PERSON_1", max_chars=500)
        assert chunks == ["Hello PERSON_1"]

    def test_chunk_text_splits_cleanly(self):
        para = "Sentence with PERSON_1 and IN_PAN_1. " * 40
        chunks = chunk_text(para, max_chars=300, overlap=30)
        assert len(chunks) > 1
        for c in chunks:
            assert len(c) <= 300

    def test_store_and_get_doc(self):
        doc_id = generate_doc_id()
        store_sanitized_doc(
            doc_id=doc_id,
            filename="sample.txt",
            original_text="Raw Priya",
            sanitized_text="Raw PERSON_1",
            entities_found=1,
            entities_replaced=1,
            entity_counts={"PERSON": 1},
            had_pii=True,
            session_id="s-doc",
        )
        loaded = get_sanitized_doc(doc_id)
        assert loaded is not None
        assert loaded.sanitized_text == "Raw PERSON_1"
        assert loaded.session_id == "s-doc"


class TestSmartMockReplies:
    """Test smart mock replies use placeholders for restoration."""

    def test_chat_mock_uses_placeholders(self):
        reply = _generate_smart_mock_reply(
            "My name is PERSON_1, email EMAIL_ADDRESS_1, phone PHONE_NUMBER_1."
        )
        assert "PERSON_1" in reply
        assert "EMAIL_ADDRESS_1" in reply
        assert "PHONE_NUMBER_1" in reply

    def test_doc_qa_mock_uses_placeholders(self):
        reply = _generate_document_qa_reply(
            "Tenant PERSON_1 with PAN IN_PAN_1 and [REDACTED_IN_AADHAAR].",
            "Who is the tenant?",
        )
        assert "PERSON_1" in reply
        assert "IN_PAN_1" in reply
