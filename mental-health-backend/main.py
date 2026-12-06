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

    yield

    logger.info("Shutting down...")
    if warmup and not warmup.done():
        warmup.cancel()
    await close_mongo_connection()


app = FastAPI(
    title=settings.API_TITLE,
    version=settings.API_VERSION,
    description=settings.API_DESCRIPTION,
    lifespan=lifespan,
)

MAX_BODY_BYTES = 25 * 1024 * 1024   # largest legitimate request: a blog post with images (~12 MB)


class BodySizeLimitMiddleware:
    """Reject oversized requests before their body is read into memory (512 MB instances)."""

    def __init__(self, app, max_bytes: int):
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            for name, value in scope.get("headers", []):
                if name == b"content-length":
                    try:
                        too_large = int(value) > self.max_bytes
                    except ValueError:
                        too_large = False
                    if too_large:
                        response = JSONResponse(status_code=413, content={"detail": "Request is too large."})
                        await response(scope, receive, send)
                        return
                    break
        await self.app(scope, receive, send)


app.add_middleware(BodySizeLimitMiddleware, max_bytes=MAX_BODY_BYTES)

# The API authenticates with bearer tokens (no cookies), so any origin may call it.
# (Added last so it wraps everything else and error responses also carry CORS headers.)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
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
