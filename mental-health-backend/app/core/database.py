from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import ASCENDING, DESCENDING
from .config import settings
import logging
import re

logger = logging.getLogger(__name__)


class Database:
    client: AsyncIOMotorClient = None
    database = None


database = Database()


def _redacted(url: str) -> str:
    """mongodb+srv://user:pass@host/... -> mongodb+srv://***@host/... (never log credentials)"""
    return re.sub(r"//[^@/]+@", "//***@", url or "")


async def connect_to_mongo():
    """Create database connection"""
    try:
        logger.info(f"Connecting to MongoDB at {_redacted(settings.DATABASE_URL)} (db: {settings.DATABASE_NAME})")
        database.client = AsyncIOMotorClient(settings.DATABASE_URL, serverSelectionTimeoutMS=15000)
        database.database = database.client[settings.DATABASE_NAME]
        await database.client.admin.command('ping')
        logger.info("Successfully connected to MongoDB")
        await ensure_indexes()
    except Exception as e:
        logger.error(f"Failed to connect to MongoDB: {e}")
        raise


async def ensure_indexes():
    """Indexes for the queries the API runs (idempotent; failures are logged, not fatal)."""
    db = database.database
    await _ensure_unique_email_index(db)
    specs = [
        (db.analysis_history, [("user_id", ASCENDING), ("timestamp", DESCENDING)], {}),
        (db.analysis_history, [("user_id", ASCENDING), ("chat_analysis_id", ASCENDING)], {}),
        (db.chat_analyses, [("user_id", ASCENDING), ("created_at", DESCENDING)], {}),
        (db.chat_imports, [("user_id", ASCENDING), ("status", ASCENDING), ("updated_at", ASCENDING)], {}),
        (db.chat_import_messages, [("import_id", ASCENDING), ("timestamp", ASCENDING), ("chunk", ASCENDING), ("seq", ASCENDING)], {}),
        (db.chat_import_messages, [("import_id", ASCENDING), ("chunk", ASCENDING)], {}),
        (db.blog_posts, [("created_at", DESCENDING)], {}),
    ]
    for collection, keys, options in specs:
        try:
            await collection.create_index(keys, **options)
        except Exception as e:
            logger.warning(f"Could not create index {keys} on {collection.name}: {e}")


async def _ensure_unique_email_index(db):
    """
    One account per email, even when two sign-ups race. Databases created before this have a plain
    email index: it is replaced, unless existing accounts already share an email.
    """
    try:
        email_indexes = [
            (name, spec) for name, spec in (await db.users.index_information()).items()
            if [tuple(k) for k in spec.get("key", [])] == [("email", 1)]
        ]
        if any(spec.get("unique") for _, spec in email_indexes):
            return
        shared = await db.users.aggregate([
            {"$group": {"_id": "$email", "n": {"$sum": 1}}}, {"$match": {"n": {"$gt": 1}}}, {"$limit": 1},
        ]).to_list(length=1)
        if shared:
            logger.warning("Some accounts share an email address: users.email stays a plain (non-unique) index")
            await db.users.create_index([("email", ASCENDING)])
            return
        for name, _ in email_indexes:
            await db.users.drop_index(name)
        await db.users.create_index([("email", ASCENDING)], unique=True)
    except Exception as e:
        logger.warning(f"Could not set up the users.email index: {e}")


async def close_mongo_connection():
    """Close database connection"""
    if database.client:
        database.client.close()
        logger.info("Disconnected from MongoDB")


def get_database():
    """Get database instance"""
    return database.database
