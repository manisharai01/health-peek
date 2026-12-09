"""Voice router - endpoints for voice/audio analysis"""
import logging
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from app.core.config import settings
from app.core.rate_limit import voice_daily_limiter, voice_limiter
from app.core.security import get_current_user
from app.core.storage import storage_guard
from app.services.analysis_service import analysis_service
from app.services.sentiment_service import sentiment_service
from app.services.voice_service import VoiceError, voice_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/voice", tags=["voice"])


async def _read_audio(file: UploadFile) -> bytes:
    data = await file.read(settings.MAX_AUDIO_BYTES + 1)
    if len(data) > settings.MAX_AUDIO_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"Audio is too large (max {settings.MAX_AUDIO_BYTES // (1024 * 1024)} MB). Please record a shorter message.",
        )
    if not data:
        raise HTTPException(status_code=400, detail="The recording is empty. Please record again.")
    return data


def _ensure_available():
    if not voice_service.is_initialized:
        raise HTTPException(
            status_code=503,
            detail="Voice analysis is not available right now. Please type your message instead.",
        )


@router.post("/transcribe", max_body_size=settings.MAX_AUDIO_REQUEST_BYTES)
async def transcribe_audio(
    file: UploadFile = File(...),
    language: Optional[str] = Form(None),
    current_user: dict = Depends(get_current_user),
):
    """Transcribe an audio file to text"""
    _ensure_available()
    voice_limiter.check(current_user["user_id"])
    voice_daily_limiter.check(current_user["user_id"])
    audio = await _read_audio(file)
    try:
        result = await voice_service.transcribe(audio, file.filename, file.content_type, language)
    except VoiceError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)
    return {"success": True, "data": result}


@router.post("/analyze", max_body_size=settings.MAX_AUDIO_REQUEST_BYTES)
async def analyze_voice(
    file: UploadFile = File(...),
    language: Optional[str] = Form(None),
    current_user: dict = Depends(get_current_user),
):
    """Transcribe audio and analyze emotions/sentiment (saved to history as a voice note)"""
    _ensure_available()
    voice_limiter.check(current_user["user_id"])
    voice_daily_limiter.check(current_user["user_id"])
    await storage_guard.ensure_room(large=False)
    audio = await _read_audio(file)
    try:
        result = await voice_service.transcribe_and_analyze(
            audio_data=audio,
            sentiment_service=sentiment_service,
            analysis_service=analysis_service,
            user_id=current_user["user_id"],
            filename=file.filename,
            content_type=file.content_type,
            language=language,
        )
    except VoiceError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)
    except Exception as e:
        logger.error(f"Voice analysis error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Voice analysis failed. Please try again.")
    return {"success": True, **result}


@router.get("/status")
async def voice_status():
    """Voice service status"""
    return {"success": True, "initialized": voice_service.is_initialized, "engine": voice_service.engine}
