"""
gateway/chats — Per-User Chat History and Conversation Management
=================================================================
"""

from gateway.chats.router import router as chats_router
from gateway.chats.store import chat_store, ChatStore
from gateway.chats.config import (
    get_max_conversations_per_user,
    get_max_messages_per_conversation,
    get_chats_db_path,
)

__all__ = [
    "chats_router",
    "chat_store",
    "ChatStore",
    "get_max_conversations_per_user",
    "get_max_messages_per_conversation",
    "get_chats_db_path",
]
