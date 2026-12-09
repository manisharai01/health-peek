import os
# Non-interactive matplotlib backend (PDF charts are rendered on the server)
os.environ.setdefault("MPLBACKEND", "Agg")

import asyncio  # noqa: E402
import logging  # noqa: E402
from contextlib import asynccontextmanager  # noqa: E402

import uvicorn  # noqa: E402
from fastapi import FastAPI, Request  # noqa: E402
from fastapi.exceptions import RequestValidationError  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from fastapi.responses import JSONResponse  # noqa: E402

from app.core.config import settings  # noqa: E402
from app.core.database import close_mongo_connection, connect_to_mongo  # noqa: E402
from app.routers import analysis, auth, blogs, companion, dashboard, voice  # noqa: E402
from app.services.sentiment_service import sentiment_service  # noqa: E402
from app.services.voice_service import voice_service  # noqa: E402
from app.utils.logging import setup_logging  # noqa: E402

logger = setup_logging()


async def warn_unclaimed_admin_emails() -> None:
    """
    ADMIN_EMAILS grants admin rights to whoever owns the account with that email. Emails aren't
    verified, so an address in the list with no account yet can be registered by anyone: say so.
    """
    from app.services.user_service import user_service
    for email in sorted(settings.ADMIN_EMAILS):
        try:
            if not await user_service.find_by_email(email):
                name, _, domain = email.partition("@")
                logger.warning("ADMIN_EMAILS lists %s***@%s, which has no account yet. Register it now "
                               "(whoever signs up with it becomes an admin) or remove it.", name[:2], domain)
        except Exception as e:
            logger.warning(f"Could not check ADMIN_EMAILS accounts: {e}")
            return


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan events"""
    logger.info("Starting Mental Health Chat Analyzer API...")
    if settings.JWT_SECRET_IS_EPHEMERAL:
        logger.warning("JWT_SECRET is not set: using a random secret, so sessions reset on every restart. "
                       "Set JWT_SECRET in the environment for production.")

    await connect_to_mongo()
    logger.info("Database connected successfully")

    # Optional heavy models (transformers / local Whisper). Off on the 512 MB free tier, where the
    # VADER-based engine and Groq speech-to-text are used instead.
    if os.getenv("DISABLE_AI_MODELS", "false").lower() != "true":
        await sentiment_service.initialize()
        await voice_service.initialize()
    else:
        logger.info("Heavy AI models skipped (DISABLE_AI_MODELS=true) - using the lexicon engine")
    logger.info("Sentiment engine: %s | voice engine: %s | companion LLM: %s",
                sentiment_service.engine_name, voice_service.engine or "unavailable",
                "groq" if settings.GROQ_API_KEY else "rule-based fallback")

    warmup = None
    if os.getenv("DISABLE_RSS_WARMUP", "false").lower() != "true":
        from app.services.rss_service import warm_cache
        warmup = asyncio.create_task(warm_cache())
    cleanup = asyncio.create_task(analysis.purge_stale_imports())
    previews = asyncio.create_task(blogs.backfill_cover_previews())
    await warn_unclaimed_admin_emails()

    yield

    logger.info("Shutting down...")
    for task in (warmup, cleanup, previews):
        if task and not task.done():
            task.cancel()
    await close_mongo_connection()


app = FastAPI(
    title=settings.API_TITLE,
    version=settings.API_VERSION,
    description=settings.API_DESCRIPTION,
    lifespan=lifespan,
    # Request bodies are counted as they arrive (chunked uploads included) and cut off with a 413
    # past this size, so nobody can fill the 512 MB instance's memory. Routes that take uploads
    # (chat parts, audio, blog images, profile pictures) set their own, larger limit.
    max_body_size=settings.MAX_REQUEST_BYTES,
)

SECURITY_HEADERS = [
    (b"x-content-type-options", b"nosniff"),
    (b"x-frame-options", b"DENY"),
    (b"referrer-policy", b"no-referrer"),
    (b"strict-transport-security", b"max-age=31536000"),
]


class SecurityHeadersMiddleware:
    """Standard hardening headers on every response (JSON and PDFs only: nothing to frame or sniff)."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                present = {name.lower() for name, _ in headers}
                headers.extend(h for h in SECURITY_HEADERS if h[0] not in present)
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_with_headers)


app.add_middleware(SecurityHeadersMiddleware)

# Browsers may call the API only from the web app's site (and local development); the mobile apps
# don't send an Origin and aren't affected. (Added last so it wraps everything else and error
# responses also carry CORS headers.)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_origin_regex=settings.CORS_ORIGIN_REGEX,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition", "Retry-After"],
)


def _field_name(loc) -> str:
    parts = [str(p) for p in loc if p not in ("body", "query", "path", "form")]
    return (parts[-1] if parts else "input").replace("_", " ")


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    """422s with a readable `detail` string (the raw list stays available under `errors`)."""
    errors = exc.errors()
    if errors:
        first = errors[0]
        message = str(first.get("msg", "Invalid input")).replace("Value error, ", "")
        detail = f"{_field_name(first.get('loc', ())).capitalize()}: {message}"
    else:
        detail = "Invalid request"
    safe_errors = [{"loc": [str(p) for p in e.get("loc", ())], "msg": str(e.get("msg", ""))} for e in errors]
    return JSONResponse(status_code=422, content={"detail": detail, "errors": safe_errors})


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    """Unexpected errors: log them, never leak internals to clients"""
    logger.error(f"Unhandled error on {request.method} {request.url.path}: {exc}", exc_info=True)
    return JSONResponse(
        status_code=500,
        content={
            "success": False,
            "message": "Internal server error",
            "detail": str(exc) if settings.DEBUG else "An unexpected error occurred. Please try again.",
        },
    )


app.include_router(auth.router)
app.include_router(analysis.router)
app.include_router(dashboard.router)
app.include_router(blogs.router)
app.include_router(voice.router)
app.include_router(companion.router)


@app.get("/health")
async def health_check():
    """Health check endpoint (also pinged by the keep-alive workflow; must stay cheap)"""
    return {
        "status": "healthy",
        "version": settings.API_VERSION,
        "ai_models_loaded": sentiment_service.is_initialized,
        "sentiment_engine": sentiment_service.engine_name,
        "voice_engine": voice_service.engine,
        "companion_llm": bool(settings.GROQ_API_KEY),
    }


@app.get("/")
async def root():
    return {"message": "Mental Health Chat Analyzer API", "version": settings.API_VERSION, "docs": "/docs"}


if __name__ == "__main__":
    uvicorn.run("main:app", host=settings.HOST, port=settings.PORT, reload=settings.DEBUG, log_level="info")
