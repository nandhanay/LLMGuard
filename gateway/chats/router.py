"""
gateway/chats/router.py — Conversation & Chat History API Router
================================================================

Provides REST endpoints for managing user conversations:
- GET /conversations — list conversations with usage limit info
- POST /conversations — create a new conversation
- GET /conversations/{id} — get conversation messages
- PATCH /conversations/{id} — rename conversation
- DELETE /conversations/{id} — hard delete conversation
"""

from __future__ import annotations

import logging
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from gateway.auth.deps import require_user
from gateway.auth.models import User
from gateway.chats.config import (
    get_max_conversations_per_user,
    get_max_messages_per_conversation,
)
from gateway.chats.store import chat_store

logger = logging.getLogger("gateway.chats")

router = APIRouter()


# ── Request / Response Schemas ─────────────────────────────────

class CreateConversationRequest(BaseModel):
    title: Optional[str] = Field("New chat", max_length=100)


class RenameConversationRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=100)


# ── Endpoints ──────────────────────────────────────────────────

@router.get("", status_code=status.HTTP_200_OK)
@router.get("/", status_code=status.HTTP_200_OK)
async def list_conversations(user: User = Depends(require_user)):
    """Return all conversations for the authenticated user (newest first)."""
    convs = chat_store.list_conversations(user.id)
    limit = get_max_conversations_per_user()
    return {
        "conversations": convs,
        "usage": {
            "count": len(convs),
            "limit": limit,
        },
    }


@router.post("", status_code=status.HTTP_201_CREATED)
@router.post("/", status_code=status.HTTP_201_CREATED)
async def create_conversation(
    payload: Optional[CreateConversationRequest] = None,
    user: User = Depends(require_user),
):
    """Create a new empty conversation for the user, enforcing the conversation limit."""
    limit = get_max_conversations_per_user()
    current_count = chat_store.count_conversations(user.id)
    if current_count >= limit:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={
                "error": "chat_limit_reached",
                "limit": limit,
                "detail": {"error": "chat_limit_reached", "limit": limit},
            },
        )

    title = (payload.title if payload and payload.title else "New chat").strip() or "New chat"
    conv = chat_store.create_conversation(user_id=user.id, title=title)
    return conv


@router.get("/{conversation_id}", status_code=status.HTTP_200_OK)
async def get_conversation(
    conversation_id: str,
    user: User = Depends(require_user),
):
    """
    Get conversation details and messages in chronological order.
    Returns 404 if not found, 403 if owned by another user.
    """
    conv = chat_store.get_conversation(conversation_id)
    if not conv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found")

    if conv["user_id"] != user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

    messages = chat_store.get_messages(conversation_id)
    msg_limit = get_max_messages_per_conversation()

    return {
        "id": conv["id"],
        "title": conv["title"],
        "created_at": conv["created_at"],
        "updated_at": conv["updated_at"],
        "message_count": len(messages),
        "message_limit": msg_limit,
        "messages": messages,
    }


@router.patch("/{conversation_id}", status_code=status.HTTP_200_OK)
async def rename_conversation(
    conversation_id: str,
    payload: RenameConversationRequest,
    user: User = Depends(require_user),
):
    """
    Rename an existing conversation.
    Returns 404 if not found, 403 if owned by another user.
    """
    conv = chat_store.get_conversation(conversation_id)
    if not conv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found")

    if conv["user_id"] != user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

    success = chat_store.rename_conversation(conversation_id, user.id, payload.title)
    if not success:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Failed to rename conversation")

    updated = chat_store.get_conversation_for_user(conversation_id, user.id)
    return updated


@router.delete("/{conversation_id}", status_code=status.HTTP_200_OK)
async def delete_conversation(
    conversation_id: str,
    user: User = Depends(require_user),
):
    """
    Hard delete a conversation and all its messages.
    Returns 404 if not found, 403 if owned by another user.
    """
    conv = chat_store.get_conversation(conversation_id)
    if not conv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found")

    if conv["user_id"] != user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

    chat_store.delete_conversation(conversation_id, user.id)
    return {"success": True, "message": "Conversation deleted"}
