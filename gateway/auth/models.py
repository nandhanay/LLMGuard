"""
gateway/auth/models.py — Data Models for Users & Authentication
================================================================

Pydantic models representing authenticated users, API requests, and responses.
"""

from __future__ import annotations

from typing import Optional
from pydantic import BaseModel, Field


class User(BaseModel):
    """Authenticated user representation."""
    id: str
    email: str
    name: Optional[str] = None
    picture: Optional[str] = None
    created_at: Optional[str] = None
    last_login: Optional[str] = None


class AuthMeResponse(BaseModel):
    """Response model for GET /auth/me."""
    authenticated: bool
    auth_enabled: bool
    dev_login_enabled: bool = False
    user: Optional[User] = None


class DevLoginRequest(BaseModel):
    """Payload for POST /auth/dev-login."""
    email: str = Field(..., min_length=3, max_length=255, description="User email address")
    name: Optional[str] = Field(default=None, max_length=255, description="Optional user display name")


class AuthSuccessResponse(BaseModel):
    """Generic auth success response."""
    success: bool = True
    message: Optional[str] = None
    user: Optional[User] = None
