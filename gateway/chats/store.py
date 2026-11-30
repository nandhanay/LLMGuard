"""
gateway/chats/store.py — Persistent Per-User Chat History Store
================================================================

PRIVACY & SECURITY NOTE:
------------------------
Stored chat history contains sensitive personal information (PII at rest).
Messages and their raw contents must NEVER be written to the audit log or
standard application logs. Audit events related to chat lifecycle (created,
deleted, limit hit) must contain identifiers and counts only.

SQLite is configured with PRAGMA secure_delete = ON to ensure hard-deleted
messages and conversation records are immediately zeroed out on disk.
"""

from __future__ import annotations

import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional, Any

from gateway.chats.config import get_chats_db_path


class ChatStore:
    """Thread-safe SQLite store for per-user conversations and messages."""

    def __init__(self, db_path: Optional[Path | str] = None) -> None:
        if db_path is None:
            self.db_path = get_chats_db_path()
        else:
            self.db_path = Path(db_path) if isinstance(db_path, str) and db_path != ":memory:" else db_path
        self._lock = threading.Lock()
        self._init_db()

    def _get_connection(self) -> sqlite3.Connection:
        if isinstance(self.db_path, Path):
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        else:
            conn = sqlite3.connect(":memory:", check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA secure_delete = ON;")
        return conn

    def _init_db(self) -> None:
        with self._lock:
            with self._get_connection() as conn:
                conn.execute("""
                    CREATE TABLE IF NOT EXISTS conversations (
                        id TEXT PRIMARY KEY,
                        user_id TEXT NOT NULL,
                        title TEXT NOT NULL,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );
                """)
                conn.execute("""
                    CREATE INDEX IF NOT EXISTS idx_conversations_user_updated
                    ON conversations (user_id, updated_at DESC);
                """)
                conn.execute("""
                    CREATE TABLE IF NOT EXISTS messages (
                        id TEXT PRIMARY KEY,
                        conversation_id TEXT NOT NULL,
                        role TEXT NOT NULL,
                        content TEXT NOT NULL,
                        sanitized_content TEXT,
                        created_at TEXT NOT NULL,
                        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                    );
                """)
                conn.execute("""
                    CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
                    ON messages (conversation_id, created_at ASC);
                """)
                conn.commit()

    def list_conversations(self, user_id: str) -> list[dict[str, Any]]:
        """Return all conversations for a user, newest updated first."""
        with self._lock:
            with self._get_connection() as conn:
                rows = conn.execute(
                    """
                    SELECT id, user_id, title, created_at, updated_at
                    FROM conversations
                    WHERE user_id = ?
                    ORDER BY updated_at DESC
                    """,
                    (user_id,),
                ).fetchall()
                return [dict(r) for r in rows]

    def count_conversations(self, user_id: str) -> int:
        """Count conversations owned by a user."""
        with self._lock:
            with self._get_connection() as conn:
                row = conn.execute(
                    "SELECT COUNT(*) AS cnt FROM conversations WHERE user_id = ?",
                    (user_id,),
                ).fetchone()
                return row["cnt"] if row else 0

    def get_conversation(self, conv_id: str) -> Optional[dict[str, Any]]:
        """Fetch conversation by ID regardless of owner."""
        with self._lock:
            with self._get_connection() as conn:
                row = conn.execute(
                    "SELECT id, user_id, title, created_at, updated_at FROM conversations WHERE id = ?",
                    (conv_id,),
                ).fetchone()
                return dict(row) if row else None

    def get_conversation_for_user(self, conv_id: str, user_id: str) -> Optional[dict[str, Any]]:
        """Fetch conversation by ID only if owned by user."""
        with self._lock:
            with self._get_connection() as conn:
                row = conn.execute(
                    "SELECT id, user_id, title, created_at, updated_at FROM conversations WHERE id = ? AND user_id = ?",
                    (conv_id, user_id),
                ).fetchone()
                return dict(row) if row else None

    def create_conversation(
        self,
        user_id: str,
        title: str = "New chat",
        conv_id: Optional[str] = None,
    ) -> dict[str, Any]:
        """Create a new conversation record."""
        now = datetime.now(timezone.utc).isoformat()
        cid = conv_id or str(uuid.uuid4())
        clean_title = title.strip() or "New chat"

        with self._lock:
            with self._get_connection() as conn:
                conn.execute(
                    """
                    INSERT INTO conversations (id, user_id, title, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (cid, user_id, clean_title, now, now),
                )
                conn.commit()

        return {
            "id": cid,
            "user_id": user_id,
            "title": clean_title,
            "created_at": now,
            "updated_at": now,
        }

    def rename_conversation(self, conv_id: str, user_id: str, title: str) -> bool:
        """Rename a conversation owned by user_id."""
        clean_title = title.strip() or "Untitled chat"
        now = datetime.now(timezone.utc).isoformat()
        with self._lock:
            with self._get_connection() as conn:
                cursor = conn.execute(
                    """
                    UPDATE conversations
                    SET title = ?, updated_at = ?
                    WHERE id = ? AND user_id = ?
                    """,
                    (clean_title, now, conv_id, user_id),
                )
                conn.commit()
                return cursor.rowcount > 0

    def delete_conversation(self, conv_id: str, user_id: str) -> bool:
        """Hard delete a conversation and its messages."""
        with self._lock:
            with self._get_connection() as conn:
                # Delete messages first explicitly (safe across SQLite foreign key setups)
                conn.execute("DELETE FROM messages WHERE conversation_id = ?", (conv_id,))
                cursor = conn.execute(
                    "DELETE FROM conversations WHERE id = ? AND user_id = ?",
                    (conv_id, user_id),
                )
                conn.commit()
                return cursor.rowcount > 0

    def count_messages(self, conv_id: str) -> int:
        """Count messages in a conversation."""
        with self._lock:
            with self._get_connection() as conn:
                row = conn.execute(
                    "SELECT COUNT(*) AS cnt FROM messages WHERE conversation_id = ?",
                    (conv_id,),
                ).fetchone()
                return row["cnt"] if row else 0

    def get_messages(self, conv_id: str) -> list[dict[str, Any]]:
        """Return messages in a conversation in chronological order."""
        with self._lock:
            with self._get_connection() as conn:
                rows = conn.execute(
                    """
                    SELECT id, conversation_id, role, content, sanitized_content, created_at
                    FROM messages
                    WHERE conversation_id = ?
                    ORDER BY created_at ASC
                    """,
                    (conv_id,),
                ).fetchall()
                return [dict(r) for r in rows]

    def add_message(
        self,
        conv_id: str,
        role: str,
        content: str,
        sanitized_content: Optional[str] = None,
        msg_id: Optional[str] = None,
    ) -> dict[str, Any]:
        """Append a message to a conversation and bump conversation updated_at."""
        mid = msg_id or str(uuid.uuid4())
        now = datetime.now(timezone.utc).isoformat()

        with self._lock:
            with self._get_connection() as conn:
                conn.execute(
                    """
                    INSERT INTO messages (id, conversation_id, role, content, sanitized_content, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (mid, conv_id, role, content, sanitized_content, now),
                )
                conn.execute(
                    "UPDATE conversations SET updated_at = ? WHERE id = ?",
                    (now, conv_id),
                )
                conn.commit()

        return {
            "id": mid,
            "conversation_id": conv_id,
            "role": role,
            "content": content,
            "sanitized_content": sanitized_content,
            "created_at": now,
        }


# Global store instance
chat_store = ChatStore()
