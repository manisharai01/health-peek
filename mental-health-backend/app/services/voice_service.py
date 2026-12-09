"""
Voice service - speech-to-text + emotion analysis.

Engines (first available wins):
* "whisper-local" - openai-whisper installed and loaded at startup (needs ~1 GB RAM; off on the free tier)
* "groq"          - Groq's free Whisper API (whisper-large-v3-turbo); needs GROQ_API_KEY
"""
import asyncio
import logging
import os
import tempfile
from typing import Dict, Optional

import httpx

from ..core.config import settings
from .groq_quota import ModelCooldown

logger = logging.getLogger(__name__)

GROQ_TRANSCRIBE_URL = "https://api.groq.com/openai/v1/audio/transcriptions"

# Content type → file extension the transcription APIs understand
AUDIO_EXTENSIONS = {
    "audio/webm": "webm", "video/webm": "webm", "audio/ogg": "ogg", "audio/opus": "opus",
    "audio/mp4": "m4a", "audio/m4a": "m4a", "audio/x-m4a": "m4a", "audio/aac": "m4a", "video/mp4": "mp4",
    "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav",
    "audio/vnd.wave": "wav", "audio/flac": "flac", "audio/x-flac": "flac", "audio/3gpp": "mp4",
}
SUPPORTED_EXTENSIONS = {"webm", "ogg", "opus", "m4a", "mp4", "mp3", "mpeg", "mpga", "wav", "flac"}

# Whisper reports languages by name; the analysis engine uses ISO codes
WHISPER_LANGUAGE_CODES = {
    "english": "en", "hindi": "hi", "marathi": "mr", "bengali": "bn", "tamil": "ta", "telugu": "te",
    "gujarati": "gu", "kannada": "kn", "malayalam": "ml", "punjabi": "pa", "urdu": "ur", "spanish": "es",
    "french": "fr", "german": "de", "portuguese": "pt", "italian": "it", "dutch": "nl", "turkish": "tr",
    "polish": "pl", "russian": "ru", "arabic": "ar", "korean": "ko", "japanese": "ja", "chinese": "zh",
}


class VoiceError(Exception):
    """Transcription failure with an HTTP status and a user-facing message."""

    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def audio_filename(filename: Optional[str], content_type: Optional[str]) -> str:
    """A file name whose extension matches the audio container (APIs detect the format from it)."""
    name = os.path.basename(filename or "") or "recording"
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext in SUPPORTED_EXTENSIONS:
        return name
    mapped = AUDIO_EXTENSIONS.get((content_type or "").split(";")[0].strip().lower())
    return f"recording.{mapped or 'webm'}"


class VoiceService:
    """Voice analysis service: local Whisper when available, otherwise Groq's free Whisper API"""

    def __init__(self):
        self.model = None
        self.local_ready = False
        self.cooldown = ModelCooldown()   # models whose free Groq quota is used up for now

    @property
    def engine(self) -> Optional[str]:
        if self.local_ready:
            return "whisper-local"
        if settings.GROQ_API_KEY:
            return "groq"
        return None

    @property
    def is_initialized(self) -> bool:
        return self.engine is not None

    async def initialize(self):
        """Load the local Whisper model (optional; skipped when the package is not installed)."""
        if os.getenv("DISABLE_VOICE", "false").lower() == "true":
            logger.info("Local Whisper disabled (DISABLE_VOICE=true)%s",
                        " - using Groq speech-to-text" if settings.GROQ_API_KEY else "")
            return
        try:
            self.model = await asyncio.to_thread(self._load_model)
            self.local_ready = True
            logger.info("Local Whisper model loaded")
        except Exception as e:
            logger.info(f"Local Whisper not available ({e}); voice uses Groq when GROQ_API_KEY is set")
            self.local_ready = False

    def _load_model(self):
        import whisper  # optional dependency
        return whisper.load_model(os.getenv("WHISPER_MODEL", "base"))

    # ── Transcription ──────────────────────────────────────────────────────

    async def transcribe(self, audio_data: bytes, filename: Optional[str] = None,
                         content_type: Optional[str] = None, language: Optional[str] = None) -> Dict:
        """Transcribe audio bytes → {"text", "language"}. Raises VoiceError."""
        if not audio_data:
            raise VoiceError(400, "The recording is empty. Please record again.")
        if len(audio_data) > settings.MAX_AUDIO_BYTES:
            raise VoiceError(413, f"Audio is too large (max {settings.MAX_AUDIO_BYTES // (1024 * 1024)} MB).")
        name = audio_filename(filename, content_type)
        if self.local_ready:
            return await self._transcribe_local(audio_data, name, language)
        if settings.GROQ_API_KEY:
            return await self._transcribe_groq(audio_data, name, content_type, language)
        raise VoiceError(503, "Voice analysis is not available right now. Please type your message instead.")

    async def _transcribe_local(self, audio_data: bytes, name: str, language: Optional[str]) -> Dict:
        suffix = "." + name.rsplit(".", 1)[-1]
        tmp_path = None
        try:
            with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
                tmp.write(audio_data)
                tmp_path = tmp.name
            options = {"language": language} if language else {}
            result = await asyncio.to_thread(lambda: self.model.transcribe(tmp_path, **options))
            return {"text": (result.get("text") or "").strip(), "language": result.get("language") or language or "en"}
        except Exception as e:
            logger.error(f"Local Whisper transcription failed: {e}")
            raise VoiceError(400, "We couldn't process this audio. Please record again.")
        finally:
            if tmp_path and os.path.exists(tmp_path):
                os.unlink(tmp_path)

    async def _transcribe_groq(self, audio_data: bytes, name: str, content_type: Optional[str],
                               language: Optional[str]) -> Dict:
        # Each Groq model has its own free quota: when the main one is used up, the fallback model is used
        models = self.cooldown.available([settings.GROQ_WHISPER_MODEL, settings.GROQ_WHISPER_FALLBACK_MODEL])
        if not models:
            raise VoiceError(429, "Voice analysis is busy right now. Please try again in a minute.")
        for model in models:
            resp = await self._post_groq(model, audio_data, name, content_type, language)
            if resp.status_code != 429:
                break
            seconds = self.cooldown.pause(model, resp.headers.get("retry-after"))
            logger.warning(f"Groq quota reached for {model}: not using it for {seconds:.0f}s")

        if resp.status_code != 200:
            logger.warning(f"Groq transcription error {resp.status_code}: {resp.text[:300]}")
            if resp.status_code == 429:
                raise VoiceError(429, "Voice analysis is busy right now. Please try again in a minute.")
            if resp.status_code in (401, 403):
                raise VoiceError(503, "Voice analysis is not configured correctly on the server.")
            if resp.status_code == 413:
                raise VoiceError(413, "Audio is too large. Please record a shorter message.")
            if resp.status_code == 400:
                raise VoiceError(400, "We couldn't process this audio. Please record at least a few seconds of speech.")
            raise VoiceError(503, "Voice analysis is temporarily unavailable. Please try again shortly.")

        payload = resp.json()
        text = (payload.get("text") or "").strip()
        segments = payload.get("segments") or []
        # Whisper "hallucinates" short phrases ("Thank you.") on silence: drop text when every
        # segment is most likely not speech
        if segments and all(float(s.get("no_speech_prob", 0)) > 0.6 for s in segments):
            text = ""
        detected = str(payload.get("language") or "").lower()
        return {"text": text, "language": WHISPER_LANGUAGE_CODES.get(detected, detected[:2] or language or "en")}

    @staticmethod
    async def _post_groq(model: str, audio_data: bytes, name: str, content_type: Optional[str],
                         language: Optional[str]) -> httpx.Response:
        data = {"model": model, "response_format": "verbose_json", "temperature": "0"}
        if language and len(language) == 2:
            data["language"] = language
        files = {"file": (name, audio_data, (content_type or "application/octet-stream").split(";")[0])}
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(60.0, connect=10.0)) as client:
                return await client.post(GROQ_TRANSCRIBE_URL, data=data, files=files,
                                         headers={"Authorization": f"Bearer {settings.GROQ_API_KEY}"})
        except httpx.TimeoutException:
            raise VoiceError(504, "Transcription took too long. Please try a shorter recording.")
        except httpx.HTTPError as e:
            logger.error(f"Groq transcription request failed: {e}")
            raise VoiceError(503, "Voice analysis is temporarily unavailable. Please try again shortly.")

    async def transcribe_and_analyze(self, audio_data: bytes, sentiment_service, analysis_service, user_id: str,
                                     filename: Optional[str] = None, content_type: Optional[str] = None,
                                     language: Optional[str] = None) -> Dict:
        """Transcribe audio, analyze the text and save it to the user's history (source "voice")."""
        transcription = await self.transcribe(audio_data, filename, content_type, language)
        text = transcription.get("text", "")
        if not text:
            return {
                "text": "",
                "language": transcription.get("language", "en"),
                "sentiment": "neutral",
                "confidence": 0.0,
                "emotions": {},
                "emoji_analysis": None,
                "analysis_id": None,
                "scores": None,
                "risk": None,
                "support_resources": [],
                "message": "No speech detected. Please speak clearly and try again.",
            }

        result = await sentiment_service.analyze_full(text, language)
        analysis_id = await analysis_service.save_analysis(
            user_id=user_id,
            message=text,
            sentiment=result["sentiment"],
            confidence=result["confidence"],
            emotions=result["emotions"],
            emoji_analysis=result["emoji_analysis"],
            source="voice",
            extra=analysis_service.build_extra(result),
        )
        return {
            "text": text,
            "language": result.get("language") or transcription.get("language", "en"),
            "sentiment": result["sentiment"],
            "confidence": result["confidence"],
            "emotions": result["emotions"],
            "emoji_analysis": result["emoji_analysis"],
            "analysis_id": analysis_id,
            "scores": result.get("scores"),
            "risk": result.get("risk"),
            "support_resources": result.get("support_resources") or [],
        }


voice_service = VoiceService()
