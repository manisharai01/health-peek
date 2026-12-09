import os
import secrets
from dotenv import load_dotenv

# Load environment variables
load_dotenv()

class Settings:
    # API Configuration
    API_TITLE = "Mental Health Chat Analyzer API"
    API_VERSION = "1.0.0"
    API_DESCRIPTION = "AI-powered mental health chat analysis platform"
    
    # Database Configuration
    DATABASE_URL = os.getenv("DATABASE_URL", "mongodb://localhost:27017")
    DATABASE_NAME = os.getenv("DATABASE_NAME", "mental_health_db")
    
    # Security Configuration
    _jwt_secret = os.getenv("JWT_SECRET", "")
    # A missing/placeholder secret would let anyone forge tokens: use a random one instead
    # (sessions then reset on restart - set JWT_SECRET in production; render.yaml generates one)
    JWT_SECRET_IS_EPHEMERAL = not _jwt_secret or _jwt_secret in (
        "your-secret-key-here", "change-this-to-a-strong-random-secret", "secret", "changeme")
    JWT_SECRET = secrets.token_urlsafe(48) if JWT_SECRET_IS_EPHEMERAL else _jwt_secret
    JWT_ALGORITHM = "HS256"
    JWT_EXPIRATION_HOURS = int(os.getenv("JWT_EXPIRATION_HOURS", str(24 * 7)))

    # Comma-separated emails that are always admins (blog authoring). Admins can promote others.
    ADMIN_EMAILS = {e.strip().lower() for e in os.getenv("ADMIN_EMAILS", "").split(",") if e.strip()}
    
    # CORS: web pages that may call the API from a browser (the apps aren't affected). Other sites
    # can't use visitors' browsers to sign up or guess passwords from thousands of addresses.
    # Comma-separated origins in CORS_ORIGINS replace the default (the GitHub Pages site);
    # FRONTEND_URL is added to them. Local development (localhost, any port) is always allowed.
    CORS_ORIGINS = sorted({
        origin.strip().rstrip("/") for origin in [
            *(os.getenv("CORS_ORIGINS", "https://manisharai01.github.io").split(",")),
            # FRONTEND_URL may include the site's path (…github.io/health-peek): only the origin counts
            "/".join(os.getenv("FRONTEND_URL", "").split("/")[:3]),
        ] if origin.strip().startswith(("http://", "https://"))
    })
    CORS_ORIGIN_REGEX = r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$"
    
    # Server Configuration
    HOST = "0.0.0.0"
    PORT = int(os.getenv("PORT", "8000"))
    DEBUG = os.getenv("DEBUG", "false").lower() == "true"
    
    # AI Model Configuration
    SENTIMENT_MODEL = "j-hartmann/emotion-english-distilroberta-base"
    EMOTION_MODEL = "cardiffnlp/twitter-roberta-base-sentiment-latest"
    
    # LLM Configuration (Groq — free tier at console.groq.com)
    GROQ_API_KEY = os.getenv("GROQ_API_KEY", "")
    GROQ_CHAT_MODEL = os.getenv("GROQ_CHAT_MODEL", "llama-3.3-70b-versatile")
    # Groq's free limits are per model: when the main model's quota runs out (it allows about 1,000
    # requests a day), replies come from this one (a much larger quota) before the rule-based replies.
    # Empty = no second model.
    GROQ_CHAT_FALLBACK_MODEL = os.getenv("GROQ_CHAT_FALLBACK_MODEL", "llama-3.1-8b-instant")
    # Speech-to-text via Groq's free Whisper endpoint (used when local Whisper is not installed)
    GROQ_WHISPER_MODEL = os.getenv("GROQ_WHISPER_MODEL", "whisper-large-v3-turbo")
    GROQ_WHISPER_FALLBACK_MODEL = os.getenv("GROQ_WHISPER_FALLBACK_MODEL", "whisper-large-v3")

    # File Upload Configuration
    MAX_FILE_SIZE = 10 * 1024 * 1024  # 10MB
    MAX_AUDIO_BYTES = 15 * 1024 * 1024
    # Data URL length (~300 KB image). The web app sends 512 px JPEGs (well under 200 KB); the
    # picture is stored with the account and sent on every sign-in, so it has to stay small.
    MAX_PROFILE_IMAGE_CHARS = 400_000
    MAX_COVER_IMAGE_BYTES = 2 * 1024 * 1024
    ALLOWED_FILE_TYPES = ["text/plain", "application/json", "text/csv"]

    # Chat import limit (characters). Larger chats exhaust the 512 MB free-tier
    # instance and the stored chat exceeds MongoDB's 16 MB document limit (~9 MB of text).
    MAX_CHAT_IMPORT_CHARS = int(os.getenv("MAX_CHAT_IMPORT_CHARS", "2000000"))
    # Chats of any size can be imported in parts (/analysis/import-chat/start); this caps one part
    MAX_CHAT_CHUNK_CHARS = int(os.getenv("MAX_CHAT_CHUNK_CHARS", "1000000"))
    # Your own messages from one import that are added to the dashboard history (most recent kept)
    MAX_HISTORY_DOCS_PER_IMPORT = int(os.getenv("MAX_HISTORY_DOCS_PER_IMPORT", "20000"))
    # One chat import: at most this many parts / characters in all (the apps accept 60 MB files),
    # and a user can upload this many chats at the same time
    MAX_CHAT_PARTS = int(os.getenv("MAX_CHAT_PARTS", "100"))
    MAX_CHAT_TOTAL_CHARS = int(os.getenv("MAX_CHAT_TOTAL_CHARS", "64000000"))
    MAX_ACTIVE_CHAT_UPLOADS = 2
    # Chats analysed at the same time (the rest wait their turn), so big imports can't use all of the
    # free tier's CPU and slow everyone else down
    MAX_CONCURRENT_IMPORTS = int(os.getenv("MAX_CONCURRENT_IMPORTS", "2"))

    # What one account can keep, so a single account can't fill the shared database
    MAX_HISTORY_DOCS_PER_USER = int(os.getenv("MAX_HISTORY_DOCS_PER_USER", "100000"))
    MAX_CHATS_PER_USER = int(os.getenv("MAX_CHATS_PER_USER", "100"))
    # The database's size limit (MongoDB Atlas free tier: 512 MB). Close to it, big uploads are refused
    # first, then small writes, so the app keeps working and people can free space. 0 = no limit.
    DB_STORAGE_LIMIT_MB = int(os.getenv("DB_STORAGE_LIMIT_MB", "512"))

    # Request body limits in bytes (counted as the body arrives, so chunked uploads can't skip them).
    # Text is at most 4 bytes per character once encoded as UTF-8 JSON.
    MAX_REQUEST_BYTES = 1024 * 1024
    MAX_PROFILE_REQUEST_BYTES = MAX_PROFILE_IMAGE_CHARS + 64 * 1024
    MAX_CHAT_PART_REQUEST_BYTES = MAX_CHAT_CHUNK_CHARS * 4 + 64 * 1024
    MAX_CHAT_IMPORT_REQUEST_BYTES = MAX_CHAT_IMPORT_CHARS * 4 + 64 * 1024
    MAX_AUDIO_REQUEST_BYTES = MAX_AUDIO_BYTES + 1024 * 1024

settings = Settings()