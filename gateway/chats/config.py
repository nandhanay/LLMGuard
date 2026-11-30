"""
gateway/chats/config.py — Chat History & Limit Configuration
=============================================================

Controls conversation and message limits per user, as well as database path.
"""

from __future__ import annotations

import os
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parent.parent.parent


def get_max_conversations_per_user() -> int:
    """Maximum number of active conversations allowed per user (default: 20)."""
    try:
        val = int(os.getenv("MAX_CONVERSATIONS_PER_USER", "20"))
        return val if val > 0 else 20
    except ValueError:
        return 20


def get_max_messages_per_conversation() -> int:
    """Maximum number of messages allowed per conversation (default: 100)."""
    try:
        val = int(os.getenv("MAX_MESSAGES_PER_CONVERSATION", "100"))
        return val if val > 0 else 100
    except ValueError:
        return 100


def get_chats_db_path() -> Path:
    """Path to the SQLite database for chat histories."""
    custom = os.getenv("LLMGUARD_CHATS_DB_PATH")
    if custom:
        return Path(custom)
    return Path(__file__).resolve().parent / "chats.db"
