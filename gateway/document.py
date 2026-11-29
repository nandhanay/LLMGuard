"""
gateway/document.py — Document Upload & PII Sanitization
==========================================================

Handles document text extraction from PDF, DOCX, and TXT files,
chunks sanitized text safely for small-context LLMs, and stores
sanitized documents for preview and download.

Supported formats:
  - PDF  (via pdfplumber, up to 20 pages)
  - DOCX (via python-docx)
  - TXT  (plain text, UTF-8 / Latin-1)
"""

from __future__ import annotations

import io
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Optional


# ── In-memory store for sanitized documents (available for download) ──

_sanitized_docs: dict[str, "DocumentResult"] = {}

MAX_FILE_SIZE = 5 * 1024 * 1024  # 5 MB
MAX_PDF_PAGES = 20
ALLOWED_EXTENSIONS = {".pdf", ".docx", ".doc", ".txt"}


# ── Text Extraction ──────────────────────────────────────────

def extract_text_with_meta(file_bytes: bytes, filename: str) -> tuple[str, Optional[int]]:
    """
    Extract plain text and optional page count from a PDF, DOCX, or TXT file.

    Raises ValueError if the file type is unsupported, exceeds page limit, or is empty.
    """
    suffix = Path(filename).suffix.lower()

    if suffix not in ALLOWED_EXTENSIONS:
        raise ValueError(
            f"Unsupported file type: '{suffix}'. "
            f"Accepted: {', '.join(sorted(ALLOWED_EXTENSIONS))}"
        )

    if suffix == ".pdf":
        return _extract_pdf(file_bytes)
    if suffix in (".docx", ".doc"):
        return _extract_docx(file_bytes), None
    if suffix == ".txt":
        return _extract_txt(file_bytes), None

    raise ValueError(f"Unsupported file type: {suffix}")


def extract_text(file_bytes: bytes, filename: str) -> str:
    """Extract plain text from a PDF, DOCX, or TXT file."""
    text, _ = extract_text_with_meta(file_bytes, filename)
    return text


def _extract_pdf(file_bytes: bytes) -> tuple[str, int]:
    """Extract text from PDF using pdfplumber, enforcing MAX_PDF_PAGES."""
    import pdfplumber

    pages: list[str] = []
    with pdfplumber.open(io.BytesIO(file_bytes)) as pdf:
        total_pages = len(pdf.pages)
        if total_pages > MAX_PDF_PAGES:
            raise ValueError(
                f"PDF has {total_pages} pages. Maximum allowed is {MAX_PDF_PAGES} pages."
            )
        for page in pdf.pages:
            text = page.extract_text()
            if text and text.strip():
                pages.append(text)

    if not pages:
        raise ValueError(
            "Could not extract any text from the PDF. It may be image-based or empty."
        )

    return "\n\n".join(pages), total_pages


def _extract_docx(file_bytes: bytes) -> str:
    """Extract text from DOCX (paragraphs + tables) using python-docx."""
    import docx

    doc = docx.Document(io.BytesIO(file_bytes))
    parts = [p.text for p in doc.paragraphs if p.text.strip()]
    for table in doc.tables:
        for row in table.rows:
            row_text = " | ".join(cell.text.strip() for cell in row.cells if cell.text.strip())
            if row_text:
                parts.append(row_text)

    if not parts:
        raise ValueError("Could not extract any text from the DOCX. It may be empty.")

    return "\n".join(parts)


def _extract_txt(file_bytes: bytes) -> str:
    """Decode plain text file."""
    try:
        text = file_bytes.decode("utf-8")
    except UnicodeDecodeError:
        text = file_bytes.decode("latin-1", errors="replace")

    if not text.strip():
        raise ValueError("The text file appears to be empty.")

    return text


# ── Post-Sanitization Chunking ───────────────────────────────

def chunk_text(text: str, max_chars: int = 2500, overlap: int = 150) -> list[str]:
    """
    Split ALREADY-SANITIZED text into overlapping chunks without breaking
    placeholders or words. Always sanitize full text first before calling this.
    """
    if not text:
        return []
    if len(text) <= max_chars:
        return [text]

    chunks: list[str] = []
    start = 0
    n = len(text)

    while start < n:
        end = min(start + max_chars, n)
        if end < n:
            # Prefer splitting on a paragraph or whitespace boundary
            split_at = text.rfind("\n\n", start, end)
            if split_at <= start + max_chars // 2:
                split_at = text.rfind("\n", start, end)
            if split_at <= start + max_chars // 2:
                split_at = text.rfind(" ", start, end)
            if split_at > start:
                end = split_at

        chunk = text[start:end].strip()
        if chunk:
            chunks.append(chunk)
        if end >= n:
            break
        start = max(end - overlap, start + 1)

    return chunks


# ── Document Result Storage ──────────────────────────────────

@dataclass
class DocumentResult:
    """Stores the result of a document sanitization for later download and Q&A."""

    doc_id: str
    session_id: str
    filename: str
    original_text: str  # never sent to LLM
    sanitized_text: str
    entities_found: int
    entities_replaced: int
    entity_counts: dict[str, int]
    had_pii: bool
    page_count: Optional[int] = None
    chunks_count: int = 1


def generate_doc_id() -> str:
    """Generate a unique document ID."""
    return str(uuid.uuid4())[:12]


def store_sanitized_doc(
    doc_id: str,
    filename: str,
    original_text: str,
    sanitized_text: str,
    entities_found: int,
    entities_replaced: int,
    entity_counts: dict[str, int],
    had_pii: bool,
    session_id: str = "session-1",
    page_count: Optional[int] = None,
    chunks_count: int = 1,
) -> DocumentResult:
    """Store a sanitized document for later download/preview/Q&A."""
    result = DocumentResult(
        doc_id=doc_id,
        session_id=session_id,
        filename=filename,
        original_text=original_text,
        sanitized_text=sanitized_text,
        entities_found=entities_found,
        entities_replaced=entities_replaced,
        entity_counts=entity_counts,
        had_pii=had_pii,
        page_count=page_count,
        chunks_count=chunks_count,
    )
    _sanitized_docs[doc_id] = result
    return result


def get_sanitized_doc(doc_id: str) -> Optional[DocumentResult]:
    """Retrieve a stored sanitized document by ID."""
    return _sanitized_docs.get(doc_id)
