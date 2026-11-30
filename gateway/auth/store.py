"""
gateway/auth/store.py — Persistent Storage for Users & Document Ownership
==========================================================================

SQLite-backed storage for user accounts (gateway/auth/users.db) and document
ownership mappings. Keeps document ownership decoupled from gateway/document.py.
"""

from __future__ import annotations

import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from gateway.auth.config import is_auth_enabled
from gateway.auth.models import User

DEFAULT_USERS_DB_PATH = Path(__file__).resolve().parent / "users.db"


class UserStore:
    """Thread-safe SQLite store for registered users."""

    def __init__(self, db_path: Optional[str | Path] = None):
        self._db_path = str(db_path or DEFAULT_USERS_DB_PATH)
        self._lock = threading.Lock()
        self._init_db()

    def _get_connection(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self._db_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        if self._db_path != ":memory:":
            Path(self._db_path).parent.mkdir(parents=True, exist_ok=True)
        with self._lock:
            with self._get_connection() as conn:
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS users (
                        id         TEXT PRIMARY KEY,
                        email      TEXT UNIQUE NOT NULL,
                        name       TEXT,
                        picture    TEXT,
                        created_at TEXT NOT NULL,
                        last_login TEXT NOT NULL
                    );
                    """
                )
                conn.execute("CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);")
                conn.commit()

    def get_user_by_id(self, user_id: str) -> Optional[User]:
        with self._lock:
            with self._get_connection() as conn:
                row = conn.execute(
                    "SELECT id, email, name, picture, created_at, last_login FROM users WHERE id = ?",
                    (user_id,),
                ).fetchone()
                if not row:
                    return None
                return User(
                    id=row["id"],
                    email=row["email"],
                    name=row["name"],
                    picture=row["picture"],
                    created_at=row["created_at"],
                    last_login=row["last_login"],
                )

    def get_user_by_email(self, email: str) -> Optional[User]:
        with self._lock:
            with self._get_connection() as conn:
                row = conn.execute(
                    "SELECT id, email, name, picture, created_at, last_login FROM users WHERE email = ?",
                    (email.lower().strip(),),
                ).fetchone()
                if not row:
                    return None
                return User(
                    id=row["id"],
                    email=row["email"],
                    name=row["name"],
                    picture=row["picture"],
                    created_at=row["created_at"],
                    last_login=row["last_login"],
                )

    def upsert_user(
        self,
        user_id: str,
        email: str,
        name: Optional[str] = None,
        picture: Optional[str] = None,
    ) -> User:
        now = datetime.now(timezone.utc).isoformat()
        normalized_email = email.lower().strip()

        with self._lock:
            with self._get_connection() as conn:
                row = conn.execute(
                    "SELECT id, created_at FROM users WHERE id = ? OR email = ?",
                    (user_id, normalized_email),
                ).fetchone()

                if row:
                    actual_id = row["id"]
                    created_at = row["created_at"]
                    conn.execute(
                        """
                        UPDATE users
                        SET email = ?, name = COALESCE(?, name), picture = COALESCE(?, picture), last_login = ?
                        WHERE id = ?
                        """,
                        (normalized_email, name, picture, now, actual_id),
                    )
                else:
                    actual_id = user_id
                    created_at = now
                    conn.execute(
                        """
                        INSERT INTO users (id, email, name, picture, created_at, last_login)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (actual_id, normalized_email, name, picture, created_at, now),
                    )
                conn.commit()

        return User(
            id=actual_id,
            email=normalized_email,
            name=name,
            picture=picture,
            created_at=created_at,
            last_login=now,
        )


class DocOwnershipStore:
    """
    Isolated store tracking which user owns which doc_id.
    Keeps document ownership logic separate from gateway/document.py.
    """

    def __init__(self, db_path: Optional[str | Path] = None):
        self._db_path = str(db_path or DEFAULT_USERS_DB_PATH)
        self._lock = threading.Lock()
        self._init_db()

    def _get_connection(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self._db_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        if self._db_path != ":memory:":
            Path(self._db_path).parent.mkdir(parents=True, exist_ok=True)
        with self._lock:
            with self._get_connection() as conn:
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS doc_ownership (
                        doc_id     TEXT PRIMARY KEY,
                        user_id    TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );
                    """
                )
                conn.execute("CREATE INDEX IF NOT EXISTS idx_doc_ownership_user ON doc_ownership(user_id);")
                conn.commit()

    def set_owner(self, doc_id: str, user_id: str) -> None:
        """Record the owner user id for a document."""
        now = datetime.now(timezone.utc).isoformat()
        with self._lock:
            with self._get_connection() as conn:
                conn.execute(
                    """
                    INSERT INTO doc_ownership (doc_id, user_id, created_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT(doc_id) DO UPDATE SET user_id = excluded.user_id
                    """,
                    (doc_id, user_id, now),
                )
                conn.commit()

    def get_owner(self, doc_id: str) -> Optional[str]:
        """Get the user_id that owns the document, if recorded."""
        with self._lock:
            with self._get_connection() as conn:
                row = conn.execute(
                    "SELECT user_id FROM doc_ownership WHERE doc_id = ?",
                    (doc_id,),
                ).fetchone()
                return row["user_id"] if row else None

    def is_owner(self, doc_id: str, user_id: str) -> bool:
        """
        Check if user_id owns doc_id.
        Always returns True when auth is disabled.
        """
        if not is_auth_enabled():
            return True

        owner = self.get_owner(doc_id)
        # If no owner was recorded (e.g., uploaded before auth or by system), allow access
        if owner is None:
            return True
        return owner == user_id


# Singletons
user_store = UserStore()
doc_ownership_store = DocOwnershipStore()
