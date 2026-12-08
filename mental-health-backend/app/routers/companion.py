"""Companion router — POST /api/companion/chat"""
from typing import List

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.core.rate_limit import companion_daily_limiter, companion_limiter
from app.core.security import get_current_user
from app.services.companion_service import companion_service

router = APIRouter(prefix="/api/companion", tags=["companion"])


MAX_MESSAGE_CHARS = 2000


class ConversationTurn(BaseModel):
    role: str = ""          # "user" | "assistant" (anything else is ignored)
    content: str = ""       # long turns are truncated server-side


class ChatRequest(BaseModel):
    message: str
    conversation_history: List[ConversationTurn] = Field(default_factory=list)


class ChatResponse(BaseModel):
    reply: str
    crisis: bool = False
    resources: List[dict] = Field(default_factory=list)


@router.post("/chat", response_model=ChatResponse)
async def chat(request: ChatRequest, current_user: dict = Depends(get_current_user)):
    message = request.message.strip()
    if not message:
        raise HTTPException(status_code=400, detail="Message cannot be empty")
    if len(message) > MAX_MESSAGE_CHARS:
        raise HTTPException(status_code=400, detail=f"Message is too long (max {MAX_MESSAGE_CHARS} characters)")
    user_id = str(current_user["user_id"])
    companion_limiter.check(user_id)
    companion_daily_limiter.check(user_id)
    history = [{"role": t.role, "content": t.content} for t in request.conversation_history[-50:]]
    result = await companion_service.chat(user_id=user_id, message=message, conversation_history=history)
    return ChatResponse(**result)
