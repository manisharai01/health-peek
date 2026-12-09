from fastapi import APIRouter, HTTPException, Depends, Query, status
from typing import Dict, List, Optional
from collections import Counter
from bson import ObjectId
from pymongo import ReturnDocument
from ..models.schemas import (
    MessageRequest, BulkMessageRequest, AnalysisResponse, BulkAnalysisResponse,
    ChatImportRequest, ChatAnalysisResponse, ChatImportStartRequest, ChatImportChunkRequest,
    ChatPreviewRequest,
)
from ..services.sentiment_service import sentiment_service
from ..services.analysis_service import analysis_service
from ..services.chat_parser import chat_parser
from ..services.chat_analyzer import chat_analyzer, ConversationAccumulator, match_participant
from ..services.language_service import language_service
from ..services.user_service import user_service
from ..core.rate_limit import (
    analysis_daily_limiter, analysis_limiter, chat_part_limiter, chat_preview_limiter, import_limiter,
)
from ..core.security import get_current_user
from ..core.storage import storage_guard
from ..core.database import get_database
from ..core.config import settings
from ..utils.serialization import json_safe, utcnow, local_day_bounds_utc
from datetime import datetime, timedelta, timezone
import asyncio
import logging
import re

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/analysis", tags=["Message Analysis"])

DEFAULT_LANGUAGE_INFO = {'detected_language': 'en', 'language_name': 'English', 'native_name': 'English',
                         'region': 'international', 'script': 'latin'}


def _object_id_or_404(value: str, what: str = "Item") -> ObjectId:
    if not ObjectId.is_valid(value):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"{what} not found")
    return ObjectId(value)


# ── Language support endpoint ─────────────────────────────────────────────────

@router.get("/languages")
async def get_supported_languages():
    """Return list of all supported languages for frontend dropdowns."""
    return {
        "languages": language_service.list_supported(),
        "total": len(language_service.list_supported()),
        "note": (
            "Pass the language 'code' as the 'language' field in any analysis request. "
            "Leave empty for auto-detection."
        ),
    }


# ── Single / bulk message analysis ────────────────────────────────────────────

def _limit_analyses(user_id: str, count: int) -> None:
    """Per-minute and per-day limits on saved analyses (429 before anything is counted)."""
    analysis_limiter.ensure_allowed(user_id, count)
    analysis_daily_limiter.ensure_allowed(user_id, count)
    analysis_limiter.record(user_id, count)
    analysis_daily_limiter.record(user_id, count)


async def _analyze_and_save(user_id: str, message: str, language: Optional[str]) -> AnalysisResponse:
    result = await sentiment_service.analyze_full(message, language)
    analysis_id = await analysis_service.save_analysis(
        user_id=user_id,
        message=message,
        sentiment=result["sentiment"],
        confidence=result["confidence"],
        emotions=result["emotions"],
        emoji_analysis=result["emoji_analysis"],
        source="direct",
        extra=analysis_service.build_extra(result),
    )
    return AnalysisResponse(
        message=message,
        sentiment=result["sentiment"],
        confidence=result["confidence"],
        emotions=result["emotions"],
        emoji_analysis=result["emoji_analysis"],
        timestamp=datetime.now(timezone.utc),
        analysis_id=analysis_id,
        language=result["language"],
        scores=result["scores"],
        risk=result["risk"],
        support_resources=result["support_resources"],
    )


@router.post("/analyze", response_model=AnalysisResponse)
async def analyze_message(request: MessageRequest, current_user: dict = Depends(get_current_user)):
    """Analyze a single message for sentiment, emotions and risk"""
    _limit_analyses(current_user["user_id"], 1)
    await storage_guard.ensure_room(large=False)
    message = request.message.strip()
    if not message:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Please enter a message to analyze")
    try:
        return await _analyze_and_save(current_user["user_id"], message, request.language)
    except Exception as e:
        logger.error(f"Analysis error: {e}", exc_info=True)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Failed to analyze message")


@router.post("/analyze-bulk", response_model=BulkAnalysisResponse)
async def analyze_bulk_messages(request: BulkMessageRequest, current_user: dict = Depends(get_current_user)):
    """Analyze multiple messages in bulk"""
    messages = [m.strip() for m in request.messages if m and m.strip()]
    if not messages:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No messages to analyze")
    if any(len(m) > 5000 for m in messages):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Each message must be under 5000 characters")
    _limit_analyses(current_user["user_id"], len(messages))  # every message is saved: each one counts
    await storage_guard.ensure_room(large=True)
    try:
        results = []
        sentiment_counts = {"positive": 0, "negative": 0, "neutral": 0}
        for message in messages:
            result = await _analyze_and_save(current_user["user_id"], message, request.language)
            results.append(result)
            sentiment_counts[result.sentiment] += 1
        avg_confidence = sum(r.confidence for r in results) / len(results)
        return BulkAnalysisResponse(
            results=results,
            summary={
                "total_messages": len(results),
                "sentiment_distribution": sentiment_counts,
                "average_confidence": round(avg_confidence, 3),
                "processing_time": "completed",
            },
            total_processed=len(results),
        )
    except Exception as e:
        logger.error(f"Bulk analysis error: {e}", exc_info=True)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Failed to analyze messages in bulk")


# ── History ───────────────────────────────────────────────────────────────────

@router.get("/history")
async def get_analysis_history(
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    current_user: dict = Depends(get_current_user)
):
    """Single-message / voice analysis history (imported chat messages are listed under chat history)"""
    try:
        analyses = await analysis_service.get_user_analyses(current_user["user_id"], limit=limit, offset=offset)
        total = await analysis_service.count_user_analyses(current_user["user_id"])
        return {"analyses": json_safe(analyses), "total": total, "limit": limit, "offset": offset}
    except Exception as e:
        logger.error(f"Get history error: {e}", exc_info=True)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Failed to get analysis history")


@router.get("/history/{analysis_id}")
async def get_analysis_by_id(analysis_id: str, current_user: dict = Depends(get_current_user)):
    """Get specific analysis by ID"""
    analysis = await analysis_service.get_analysis_by_id(analysis_id, current_user["user_id"])
    if not analysis:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Analysis not found")
    return json_safe(analysis)


@router.delete("/history/by-date/{date}")
async def delete_analyses_by_date(
    date: str,
    tz_offset: int = Query(0, ge=-900, le=900),
    current_user: dict = Depends(get_current_user)
):
    """Delete all single message analyses for a (user-local) calendar day, YYYY-MM-DD"""
    try:
        target_date = datetime.strptime(date, "%Y-%m-%d")
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid date format. Use YYYY-MM-DD (e.g., 2025-11-07)"
        )
    start_utc, end_utc = local_day_bounds_utc(target_date, tz_offset)
    db = get_database()
    result = await db.analysis_history.delete_many({
        "user_id": current_user["user_id"],
        "timestamp": {"$gte": start_utc, "$lt": end_utc},
        "$or": [{"source": {"$exists": False}}, {"source": {"$ne": "bulk_import"}}],
    })
    logger.info(f"Deleted {result.deleted_count} analyses for {date} (user {current_user['user_id']})")
    return {
        "message": f"Successfully deleted all analyses for {date}",
        "deleted_count": result.deleted_count,
        "date": date,
    }


@router.delete("/history/{analysis_id}")
async def delete_analysis(analysis_id: str, current_user: dict = Depends(get_current_user)):
    """Delete specific analysis"""
    if not await analysis_service.delete_analysis(analysis_id, current_user["user_id"]):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Analysis not found")
    return {"message": "Analysis deleted successfully"}


# ── Chat import helpers ───────────────────────────────────────────────────────

def _history_doc(msg: dict, user_id: str, chat_analysis_id: str, tz_offset: Optional[int]) -> Optional[dict]:
    """
    One of the user's own chat messages for analysis_history (dashboard, mood trends, suggestions,
    reports). Skips media/deleted placeholders and short neutral filler ("ok", "haan", "k").
    Uses the sentiment result ConversationAccumulator already computed for the message.
    """
    if (msg.get("kind") or "text") != "text":
        return None
    text = (msg.get("message") or "").strip()
    result = msg.get("_analysis")
    if not text or not result:
        return None
    if result["sentiment"] == "neutral" and len(text.split()) < 4:
        return None
    ts = msg["timestamp"]
    if tz_offset is not None:
        ts = ts + timedelta(minutes=tz_offset)  # the export's wall-clock time → UTC
    text = text[:2000]  # what is stored (and shown) for the message
    emoji_sentiment, emoji_confidence = sentiment_service.analyze_emoji_sentiment(text)
    return {
        "user_id": user_id,
        "message": text,
        "sentiment": result["sentiment"],
        "confidence": result["confidence"],
        "emotions": result["emotions"],
        "compound": result["compound"],
        "risk_level": result["risk"]["level"],
        "language": result.get("language"),
        "emoji_analysis": {"sentiment": emoji_sentiment, "confidence": emoji_confidence} if emoji_sentiment != "neutral" else None,
        "timestamp": ts,
        "created_at": utcnow(),
        "source": "bulk_import",
        "chat_analysis_id": chat_analysis_id,  # lets deleting the chat import remove these too
    }


def _chat_analysis_response(analysis_id: str, analysis: dict, total_messages: int, format_detected: str) -> ChatAnalysisResponse:
    return ChatAnalysisResponse(
        analysis_id=analysis_id,
        participants=analysis.get('participants', {}),
        basic_stats=analysis.get('basic_stats', {}),
        messaging_patterns=analysis.get('messaging_patterns', {}),
        engagement_metrics=analysis.get('engagement_metrics', {}),
        sentiment_analysis=analysis.get('sentiment_analysis', {}),
        red_flags=analysis.get('red_flags', {}),
        emoji_stats=analysis.get('emoji_stats', {}),
        time_analysis=analysis.get('time_analysis', {}),
        language_info=analysis.get('language_info') or DEFAULT_LANGUAGE_INFO,
        conversation_period=analysis.get('conversation_period', {}),
        total_messages_analyzed=total_messages,
        format_detected=format_detected,
        summary=analysis.get('summary'),
    )


_JSON_FROM_RE = re.compile(r'"from"\s*:\s*"((?:[^"\\]|\\.)*)"')
_JSON_DATE_RE = re.compile(r'"date"\s*:\s*"(\d{4}-\d{2}-\d{2}T[\d:]+)"')


def _preview(content: str, format_type: Optional[str]) -> Dict:
    parsed = chat_parser.parse_with_meta(content, format_type)
    messages = parsed["messages"]
    if messages:
        counts = Counter(m["sender"] for m in messages)
        stamps = [m["timestamp"] for m in messages]
        return {
            "format_detected": parsed["format"],
            "participants": [{"name": n, "message_count": c} for n, c in counts.most_common(50)],
            "total_messages": len(messages),
            "has_timestamps": parsed["has_timestamps"],
            "date_range": {"start": min(stamps).isoformat(), "end": max(stamps).isoformat()} if parsed["has_timestamps"] else None,
        }
    # A large Telegram JSON export cut off for the preview no longer parses: read the senders directly
    senders = Counter(json_unescape(s) for s in _JSON_FROM_RE.findall(content))
    if senders:
        dates = _JSON_DATE_RE.findall(content)
        return {
            "format_detected": "telegram",
            "participants": [{"name": n, "message_count": c} for n, c in senders.most_common(50)],
            "total_messages": sum(senders.values()),
            "has_timestamps": bool(dates),
            "date_range": {"start": min(dates), "end": max(dates)} if dates else None,
        }
    return {"format_detected": parsed["format"], "participants": [], "total_messages": 0,
            "has_timestamps": False, "date_range": None}


def json_unescape(value: str) -> str:
    try:
        import json
        return json.loads(f'"{value}"')
    except ValueError:
        return value


@router.post("/import-chat/preview", max_body_size=settings.MAX_CHAT_PART_REQUEST_BYTES)
async def preview_chat_import(request: ChatPreviewRequest, current_user: dict = Depends(get_current_user)):
    """
    Parse the start of an export and list its participants so the user can say which one they are.
    Nothing is stored.
    """
    chat_preview_limiter.check(current_user["user_id"])
    content = request.content[:settings.MAX_CHAT_CHUNK_CHARS]
    preview = await asyncio.to_thread(_preview, content, request.format_type)
    if not preview["participants"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No messages could be found in this file. Please export the chat as text "
                   "(WhatsApp: ⋮ → More → Export chat → Without media) and try again."
        )
    user = await user_service.get_user_by_id(current_user["user_id"])
    names = [p["name"] for p in preview["participants"]]
    preview["suggested_user"] = match_participant((user or {}).get("full_name"), names) if user else None
    return preview


# ── Per-account storage ───────────────────────────────────────────────────────

async def _history_room(db, user_id: str) -> int:
    """How many more messages this account may keep in its history."""
    return settings.MAX_HISTORY_DOCS_PER_USER - await db.analysis_history.count_documents({"user_id": user_id})


async def _ensure_room_for_import(user_id: str) -> None:
    """One account can't fill the shared database: refuse new imports past its share, or when it's nearly full."""
    await storage_guard.ensure_room(large=True)
    db = get_database()
    if await db.chat_analyses.count_documents({"user_id": user_id}) >= settings.MAX_CHATS_PER_USER:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"You have {settings.MAX_CHATS_PER_USER} imported chats, the most an account can keep. "
                   "Please delete some older imported chats, then try again.",
        )
    if await _history_room(db, user_id) <= 0:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Your history is full. Please delete some older imported chats, then try again.",
        )


# ── Single-request chat import (small chats; kept for older clients) ─────────

@router.post("/import-chat", response_model=ChatAnalysisResponse, max_body_size=settings.MAX_CHAT_IMPORT_REQUEST_BYTES)
async def import_and_analyze_chat(request: ChatImportRequest, current_user: dict = Depends(get_current_user)):
    """Import and analyze a whole chat in one request (use the chunked endpoints for big chats)"""
    import_limiter.check(current_user["user_id"])
    await _ensure_room_for_import(current_user["user_id"])
    if len(request.content) > settings.MAX_CHAT_IMPORT_CHARS:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=(
                f"Chat is too long to import in one go ({len(request.content):,} characters). "
                f"Please update the app, or keep it under {settings.MAX_CHAT_IMPORT_CHARS:,} characters."
            )
        )
    try:
        parsed = await asyncio.to_thread(chat_parser.parse_with_meta, request.content, request.format_type)
        messages = parsed["messages"]
        if not messages:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="No messages could be parsed from the content. Please check the format."
            )
        analysis = await asyncio.to_thread(
            chat_analyzer.analyze_conversation,
            messages, request.current_user_name, request.language, parsed["has_timestamps"],
        )

        db = get_database()
        now = utcnow()
        result = await db.chat_analyses.insert_one({
            "user_id": current_user["user_id"],
            "format_detected": parsed["format"],
            "total_messages": len(messages),
            "messages_count": len(messages),
            "analysis": analysis,
            "created_at": now,
            "updated_at": now,
        })
        analysis_id = str(result.inserted_id)

        you = (analysis.get("summary") or {}).get("your_name")
        history_docs = []
        if you:
            for msg in messages:
                if msg["sender"] == you:
                    doc = _history_doc(msg, current_user["user_id"], analysis_id, request.tz_offset)
                    if doc:
                        history_docs.append(doc)
            keep = min(settings.MAX_HISTORY_DOCS_PER_IMPORT, await _history_room(db, current_user["user_id"]))
            history_docs = history_docs[-keep:] if keep > 0 else []
            if history_docs:
                await db.analysis_history.insert_many(history_docs)
        analysis["summary"]["saved_to_dashboard"] = len(history_docs)
        await db.chat_analyses.update_one({"_id": result.inserted_id},
                                          {"$set": {"analysis.summary.saved_to_dashboard": len(history_docs)}})
        logger.info(f"Chat analysis {analysis_id}: {len(messages)} messages, {len(history_docs)} saved to history")
        return _chat_analysis_response(analysis_id, analysis, len(messages), parsed["format"])
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Chat import error: {e}", exc_info=True)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                            detail="Failed to import and analyze the chat. Please try again.")


# ── Chunked chat import (chats of any size) ───────────────────────────────────
# The client uploads a chat in parts; each part is parsed and staged in chat_import_messages.
# A background job then streams the staged messages in timestamp order through
# ConversationAccumulator, so server memory stays bounded however large the chat is.
# The client polls GET /import-chat/{id} until the job is done.

IMPORT_SORT = [("timestamp", 1), ("chunk", 1), ("seq", 1)]  # same order as a stable sort by timestamp
IMPORT_BATCH_SIZE = 2000
IMPORT_MAX_ATTEMPTS = 3
_import_jobs: Dict[str, asyncio.Task] = {}
# Imports analysed at the same time (MAX_CONCURRENT_IMPORTS); the others wait in _waiting_imports
_import_slots = asyncio.Semaphore(max(1, settings.MAX_CONCURRENT_IMPORTS))
_waiting_imports: set = set()


class ChatImportError(Exception):
    """An import problem whose message can be shown to the user as-is."""


async def purge_stale_imports() -> None:
    """
    Delete chat uploads nobody finished (failed, or no new part for a day) with their staged
    messages. Runs at startup: someone who never comes back would otherwise leave them forever.
    """
    db = get_database()
    cutoff = utcnow() - timedelta(days=1)
    try:
        stale = await db.chat_imports.find(
            {"status": {"$in": ["uploading", "failed"]}, "updated_at": {"$lt": cutoff}}, {"_id": 1}
        ).to_list(length=1000)
        for old in stale:
            await db.chat_import_messages.delete_many({"import_id": str(old["_id"])})
            await db.chat_imports.delete_one({"_id": old["_id"]})
        if stale:
            logger.info(f"Removed {len(stale)} abandoned chat uploads")
    except Exception as e:
        logger.warning(f"Could not clean up abandoned chat uploads: {e}")


async def _get_import_session(db, import_id: str, user_id: str) -> dict:
    session = None
    if ObjectId.is_valid(import_id):
        session = await db.chat_imports.find_one({"_id": ObjectId(import_id), "user_id": user_id})
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat import not found")
    return session


def _ensure_import_job(import_id: str, user_id: str) -> None:
    """Start the analysis job unless it is already running in this process."""
    if import_id in _import_jobs:
        return
    task = asyncio.create_task(_run_import_job_when_free(import_id, user_id))
    _import_jobs[import_id] = task
    task.add_done_callback(lambda _: _import_jobs.pop(import_id, None))


async def _run_import_job_when_free(import_id: str, user_id: str) -> None:
    _waiting_imports.add(import_id)
    try:
        async with _import_slots:
            _waiting_imports.discard(import_id)
            await _run_import_job(import_id, user_id)
    finally:
        _waiting_imports.discard(import_id)


async def _run_import_job(import_id: str, user_id: str) -> None:
    db = get_database()
    session_id = ObjectId(import_id)
    try:
        session = await db.chat_imports.find_one_and_update(
            {"_id": session_id}, {"$inc": {"attempts": 1}, "$set": {"processed": 0}}, return_document=ReturnDocument.AFTER
        )
        if session is None:
            return
        if session.get("attempts", 1) > IMPORT_MAX_ATTEMPTS:
            raise ChatImportError("The analysis was interrupted too many times. Please try the import again.")

        # A fixed id for the chat analysis lets a restarted job replace a partial earlier attempt
        chat_analysis_id = session.get("chat_analysis_id") or str(ObjectId())
        await db.chat_imports.update_one({"_id": session_id}, {"$set": {"chat_analysis_id": chat_analysis_id}})
        await db.analysis_history.delete_many({"user_id": user_id, "chat_analysis_id": chat_analysis_id})

        query = {"import_id": import_id}
        total = await db.chat_import_messages.count_documents(query)
        if total == 0:
            raise ChatImportError("No messages could be parsed from the content. Please check the format.")
        logger.info(f"Analyzing chat import {import_id}: {total:,} messages")

        language = session.get("language")
        if not (language and language_service.is_supported(language)):
            sample = []
            async for doc in db.chat_import_messages.find(query, {"_id": 0, "message": 1, "kind": 1}).sort(IMPORT_SORT).batch_size(500):
                if (doc.get("kind") or "text") == "text" and len(doc["message"].strip()) > 10:
                    sample.append(doc)
                if len(sample) >= 200:
                    break
            language = await asyncio.to_thread(chat_analyzer._detect_conversation_language, sample)

        senders = await db.chat_import_messages.distinct("sender", query)
        you = match_participant(session.get("current_user_name"), senders)
        your_total = await db.chat_import_messages.count_documents({**query, "sender": you}) if you else 0
        keep = max(0, min(settings.MAX_HISTORY_DOCS_PER_IMPORT, await _history_room(db, user_id)))
        skip_before = max(0, your_total - keep)  # keep the most recent ones
        tz_offset = session.get("tz_offset")

        accumulator = ConversationAccumulator(total, you or session.get("current_user_name"), language,
                                              session.get("has_timestamps", True))
        counts = {"saved": 0, "yours_seen": 0}

        async def process(batch: List[dict]) -> None:
            await asyncio.to_thread(accumulator.add_many, batch)
            history_docs = []
            if you:
                for msg in batch:
                    if msg["sender"] != you:
                        continue
                    counts["yours_seen"] += 1
                    if counts["yours_seen"] <= skip_before:
                        continue
                    doc = _history_doc(msg, user_id, chat_analysis_id, tz_offset)
                    if doc:
                        history_docs.append(doc)
            if history_docs:
                await db.analysis_history.insert_many(history_docs)
                counts["saved"] += len(history_docs)
            await db.chat_imports.update_one(
                {"_id": session_id}, {"$set": {"processed": accumulator.count, "updated_at": utcnow()}}
            )

        batch = []
        projection = {"_id": 0, "timestamp": 1, "sender": 1, "message": 1, "kind": 1}
        async for doc in db.chat_import_messages.find(query, projection).sort(IMPORT_SORT).batch_size(IMPORT_BATCH_SIZE):
            batch.append(doc)
            if len(batch) >= IMPORT_BATCH_SIZE:
                await process(batch)
                batch = []
        if batch:
            await process(batch)

        analysis = await asyncio.to_thread(accumulator.result)
        analysis.setdefault("summary", {})["saved_to_dashboard"] = counts["saved"]
        now = utcnow()
        await db.chat_analyses.replace_one({"_id": ObjectId(chat_analysis_id)}, {
            "user_id": user_id,
            "format_detected": session.get("detected_format") or "unknown",
            "total_messages": total,
            "messages_count": total,
            "analysis": analysis,
            "created_at": now,
            "updated_at": now
        }, upsert=True)
        await db.chat_imports.update_one({"_id": session_id}, {"$set": {
            "status": "done", "processed": total, "saved_messages": counts["saved"], "updated_at": now
        }})
        # The staged copy of the chat is no longer needed
        await db.chat_import_messages.delete_many(query)
        logger.info(f"Chat import {import_id} analyzed: {total:,} messages, saved {counts['saved']:,} to analysis_history")
    except Exception as e:
        logger.error(f"Chat import {import_id} failed: {e}", exc_info=not isinstance(e, ChatImportError))
        error = str(e) if isinstance(e, ChatImportError) else "Failed to analyze the chat. Please try again."
        try:
            await db.chat_imports.update_one({"_id": session_id}, {"$set": {
                "status": "failed", "error": error, "updated_at": utcnow()
            }})
        except Exception:
            # Status stays 'processing'; the next status poll restarts the job (up to IMPORT_MAX_ATTEMPTS)
            logger.exception(f"Could not record failure of chat import {import_id}")


@router.post("/import-chat/start")
async def start_chat_import(request: ChatImportStartRequest, current_user: dict = Depends(get_current_user)):
    """Begin a chat import of any size; upload it with /import-chat/{id}/chunk, then call /finish"""
    import_limiter.check(current_user["user_id"])
    await _ensure_room_for_import(current_user["user_id"])
    db = get_database()
    user_id = current_user["user_id"]
    now = utcnow()

    # Clean up this user's abandoned uploads (a closed tab, a stopped import, a failed analysis):
    # failed ones after a day, and only the newest unfinished uploads are kept, so parts staged
    # by uploads that were never finished can't pile up in the database
    stale = await db.chat_imports.find({
        "user_id": user_id, "status": "failed", "updated_at": {"$lt": now - timedelta(days=1)}
    }, {"_id": 1}).to_list(length=None)
    uploading = await db.chat_imports.find(
        {"user_id": user_id, "status": "uploading"}, {"_id": 1}
    ).sort("updated_at", -1).to_list(length=None)
    for old in stale + uploading[settings.MAX_ACTIVE_CHAT_UPLOADS - 1:]:
        await db.chat_import_messages.delete_many({"import_id": str(old["_id"])})
        await db.chat_imports.delete_one({"_id": old["_id"]})

    result = await db.chat_imports.insert_one({
        "user_id": user_id,
        "status": "uploading",
        "format_type": request.format_type,
        "current_user_name": (request.current_user_name or "").strip() or None,
        "language": request.language,
        "tz_offset": request.tz_offset,
        "chunks_received": [],
        "total_messages": 0,
        "processed": 0,
        "attempts": 0,
        "created_at": now,
        "updated_at": now
    })
    logger.info(f"Chat import {result.inserted_id} started by user {user_id}")
    return {"import_id": str(result.inserted_id), "max_chunk_chars": settings.MAX_CHAT_CHUNK_CHARS}


@router.post("/import-chat/{import_id}/chunk", max_body_size=settings.MAX_CHAT_PART_REQUEST_BYTES)
async def upload_chat_chunk(import_id: str, request: ChatImportChunkRequest, current_user: dict = Depends(get_current_user)):
    """Parse one part of a chat and stage its messages (re-sending a part is safe)"""
    chat_part_limiter.check(current_user["user_id"])
    if len(request.content) > settings.MAX_CHAT_CHUNK_CHARS:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"Each part must be under {settings.MAX_CHAT_CHUNK_CHARS:,} characters"
        )
    if request.index >= settings.MAX_CHAT_PARTS:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="This chat is too long to import. Please export a shorter date range."
        )

    await storage_guard.ensure_room(large=True)
    db = get_database()
    session = await _get_import_session(db, import_id, current_user["user_id"])
    if session["status"] != "uploading":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This chat import is no longer accepting uploads")
    if request.index in session["chunks_received"]:
        return {"index": request.index, "status": "already_received"}
    if request.index > 0 and 0 not in session["chunks_received"]:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Upload part 0 first")
    if session.get("total_chars", 0) + len(request.content) > settings.MAX_CHAT_TOTAL_CHARS:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="This chat is too long to import. Please export a shorter date range."
        )

    # Part 0 decides the chat format and how dates are written (DD/MM vs MM/DD) for the other parts
    format_type = session.get("detected_format") or session.get("format_type")
    parsed = await asyncio.to_thread(
        chat_parser.parse_with_meta, request.content, format_type, session.get("date_order")
    )
    messages = parsed["messages"]

    # A retried part may have been partly stored by the failed attempt
    await db.chat_import_messages.delete_many({"import_id": import_id, "chunk": request.index})
    if messages:
        storage_guard.note_write(len(request.content) * 2 + len(messages) * 150)
        await db.chat_import_messages.insert_many([
            {
                "import_id": import_id, "chunk": request.index, "seq": seq,
                "timestamp": msg["timestamp"], "sender": msg["sender"],
                "message": msg["message"], "platform": msg["platform"], "kind": msg.get("kind", "text"),
            }
            for seq, msg in enumerate(messages)
        ])

    updates = {"updated_at": utcnow()}
    if request.index == 0:
        updates.update({
            "detected_format": parsed["format"],
            "date_order": parsed["date_order"],
            "has_timestamps": parsed["has_timestamps"],
        })
    await db.chat_imports.update_one({"_id": session["_id"]}, {
        "$addToSet": {"chunks_received": request.index},
        "$inc": {"total_messages": len(messages), "total_chars": len(request.content)},
        "$set": updates
    })
    logger.info(f"Chat import {import_id}: part {request.index} parsed {len(messages):,} messages ({parsed['format']})")
    return {"index": request.index, "messages": len(messages)}


@router.post("/import-chat/{import_id}/finish")
async def finish_chat_import(import_id: str, current_user: dict = Depends(get_current_user)):
    """Start analyzing all uploaded parts in the background; poll GET /import-chat/{id} for the result"""
    db = get_database()
    session = await _get_import_session(db, import_id, current_user["user_id"])
    if session["status"] == "done":
        return {"status": "done"}
    if session["status"] == "uploading" and not session.get("total_messages"):
        await db.chat_imports.update_one({"_id": session["_id"]}, {"$set": {
            "status": "failed", "updated_at": utcnow(),
            "error": "No messages could be parsed from the content. Please check the format.",
        }})
        return {"status": "failed"}
    if session["status"] in ("uploading", "failed"):
        await db.chat_imports.update_one({"_id": session["_id"]}, {"$set": {
            "status": "processing", "error": None, "attempts": 0, "updated_at": utcnow()
        }})
    _ensure_import_job(import_id, current_user["user_id"])
    return {"status": "processing"}


@router.get("/import-chat/{import_id}")
async def get_chat_import_status(import_id: str, current_user: dict = Depends(get_current_user)):
    """Progress of a chat import; includes the full analysis once status is 'done'"""
    db = get_database()
    session = await _get_import_session(db, import_id, current_user["user_id"])

    if session["status"] == "processing":
        # Resumes the analysis if the server restarted while it was running
        _ensure_import_job(import_id, current_user["user_id"])

    response = {
        "status": session["status"],
        "processed": session.get("processed", 0),
        "total": session.get("total_messages", 0),
        "queued": import_id in _waiting_imports,  # waiting for other imports to finish
    }
    if session["status"] == "failed":
        response["error"] = session.get("error") or "The import failed. Please try again."
    elif session["status"] == "done":
        chat_id = session.get("chat_analysis_id")
        chat = await db.chat_analyses.find_one({"_id": ObjectId(chat_id)}) if chat_id and ObjectId.is_valid(chat_id) else None
        if not chat:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="This chat analysis was deleted")
        response["result"] = _chat_analysis_response(
            chat_id, chat["analysis"], chat["total_messages"], chat["format_detected"]
        )
    return response


# ── Saved chat analyses ───────────────────────────────────────────────────────

@router.get("/chat-history")
async def get_chat_analyses(
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    current_user: dict = Depends(get_current_user)
):
    """Get user's chat analysis history (conversation imports - separate from single message analyses)"""
    try:
        db = get_database()
        query = {"user_id": current_user["user_id"]}
        total_count = await db.chat_analyses.count_documents(query)
        cursor = db.chat_analyses.find(query, {"messages": 0}).sort("created_at", -1).skip(offset).limit(limit)
        analyses = []
        async for doc in cursor:
            doc["id"] = str(doc.pop("_id"))
            analyses.append(doc)
        return {"analyses": json_safe(analyses), "total": total_count, "limit": limit, "offset": offset}
    except Exception as e:
        logger.error(f"Get chat history error: {e}", exc_info=True)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Failed to get chat analysis history")


@router.get("/chat-history/{analysis_id}")
async def get_chat_analysis_by_id(analysis_id: str, current_user: dict = Depends(get_current_user)):
    """Get specific chat analysis by ID"""
    oid = _object_id_or_404(analysis_id, "Chat analysis")
    db = get_database()
    analysis = await db.chat_analyses.find_one({"_id": oid, "user_id": current_user["user_id"]}, {"messages": 0})
    if not analysis:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat analysis not found")
    analysis["id"] = str(analysis.pop("_id"))
    return json_safe(analysis)


@router.post("/migrate-bulk-imports")
async def migrate_bulk_import_sources(current_user: dict = Depends(get_current_user)):
    """
    One-off migration for very old imports: tag their messages with source='bulk_import'.
    (Not needed for imports made with the current version.)
    """
    try:
        db = get_database()
        chat_analyses = await db.chat_analyses.find({"user_id": current_user["user_id"]}, {"created_at": 1}).to_list(length=100)
        total_updated = 0
        for chat in chat_analyses:
            chat_timestamp = chat.get("created_at")
            if not chat_timestamp:
                continue
            result = await db.analysis_history.update_many(
                {
                    "user_id": current_user["user_id"],
                    "source": {"$exists": False},
                    "created_at": {"$gte": chat_timestamp - timedelta(minutes=5), "$lte": chat_timestamp + timedelta(minutes=5)},
                },
                {"$set": {"source": "bulk_import"}},
            )
            total_updated += result.modified_count
        return {"message": "Migration completed successfully", "updated_count": total_updated,
                "chat_analyses_checked": len(chat_analyses)}
    except Exception as e:
        logger.error(f"Migration error: {e}", exc_info=True)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Failed to migrate bulk imports")


@router.delete("/chat-history/{chat_id}")
async def delete_chat_import(chat_id: str, current_user: dict = Depends(get_current_user)):
    """Delete a specific chat import and all its associated messages"""
    oid = _object_id_or_404(chat_id, "Chat import")
    db = get_database()
    chat_analysis = await db.chat_analyses.find_one({"_id": oid, "user_id": current_user["user_id"]}, {"created_at": 1})
    if not chat_analysis:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat import not found")

    # Messages from this import carry the chat's id; very old imports didn't tag them, so those are
    # matched by when they were saved (their "timestamp" is the original chat time, not the import time)
    conditions = [{"chat_analysis_id": chat_id}]
    chat_timestamp = chat_analysis.get("created_at")
    if chat_timestamp:
        conditions.append({
            "chat_analysis_id": {"$exists": False},
            "created_at": {"$gte": chat_timestamp - timedelta(minutes=5), "$lte": chat_timestamp + timedelta(minutes=15)},
        })
    messages_result = await db.analysis_history.delete_many({
        "user_id": current_user["user_id"], "source": "bulk_import", "$or": conditions,
    })
    chat_result = await db.chat_analyses.delete_one({"_id": oid, "user_id": current_user["user_id"]})
    logger.info(f"Deleted chat import {chat_id} and {messages_result.deleted_count} messages")
    return {
        "message": "Chat import deleted successfully",
        "deleted_messages": messages_result.deleted_count,
        "deleted_chat_analysis": chat_result.deleted_count > 0,
        "chat_id": chat_id,
    }
