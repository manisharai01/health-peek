import asyncio
from motor.motor_asyncio import AsyncIOMotorCollection
from bson import ObjectId
from pymongo.errors import DuplicateKeyError
from typing import Dict, Optional
import logging
import re
from ..core.config import settings
from ..core.database import get_database
from ..models.schemas import UserCreate
from ..core.security import hash_password, verify_password
from ..utils.serialization import utcnow

logger = logging.getLogger(__name__)

# Checked when the email is unknown, so a missing account takes as long to reject as a wrong
# password (no finding out which emails are registered by timing the login).
_DUMMY_HASH = hash_password("not-a-real-password")


def normalize_email(email: str) -> str:
    return (email or "").strip().lower()


class UserService:
    def __init__(self):
        self.db = None
        self.users_collection: AsyncIOMotorCollection = None

    def _get_collections(self):
        """Get database collections"""
        if self.db is None:
            self.db = get_database()
            self.users_collection = self.db.users

    @staticmethod
    def _public(user: Dict) -> Dict:
        email = user.get("email", "")
        return {
            "id": str(user["_id"]),
            "email": email,
            "full_name": user.get("full_name"),
            "profile_image": user.get("profile_image"),
            "created_at": user.get("created_at") or utcnow(),
            "is_active": user.get("is_active", True),
            "is_admin": bool(user.get("is_admin")) or normalize_email(email) in settings.ADMIN_EMAILS,
        }

    async def find_by_email(self, email: str) -> Optional[Dict]:
        """Case-insensitive lookup (older accounts may have been stored with capitals)."""
        self._get_collections()
        normalized = normalize_email(email)
        user = await self.users_collection.find_one({"email": normalized})
        if user is None and normalized:
            user = await self.users_collection.find_one(
                {"email": {"$regex": f"^{re.escape(normalized)}$", "$options": "i"}}
            )
        return user

    async def create_user(self, user_data: UserCreate) -> Dict:
        """Create a new user"""
        self._get_collections()
        email = normalize_email(user_data.email)

        if await self.find_by_email(email):
            raise ValueError("User with this email already exists")

        full_name = (user_data.full_name or "").strip() or None
        user_doc = {
            "email": email,
            # PBKDF2 is deliberately slow: run it off the event loop so other requests aren't stalled
            "password": await asyncio.to_thread(hash_password, user_data.password),
            "full_name": full_name,
            "profile_image": user_data.profile_image,
            "created_at": utcnow(),
            "is_active": True,
        }
        try:
            result = await self.users_collection.insert_one(user_doc)
        except DuplicateKeyError:  # the same email registered at the same moment (unique index)
            raise ValueError("User with this email already exists")
        user_doc["_id"] = result.inserted_id
        logger.info(f"Created user {result.inserted_id}")
        return self._public(user_doc)

    async def authenticate_user(self, email: str, password: str) -> Optional[Dict]:
        """Authenticate user credentials"""
        return await self.check_credentials(await self.find_by_email(email), password)

    async def check_credentials(self, user: Optional[Dict], password: str) -> Optional[Dict]:
        """
        The public user when `password` is right for `user` (a document from find_by_email, or None
        for an unknown email: the password is still checked, so both take as long).
        """
        stored = (user or {}).get("password") or _DUMMY_HASH
        valid = await asyncio.to_thread(verify_password, password, stored)
        if not user or not valid:
            return None
        if not user.get("is_active", True):
            return None
        return self._public(user)

    async def get_user_by_id(self, user_id: str) -> Optional[Dict]:
        """Get user by ID (without the password hash)"""
        self._get_collections()
        if not ObjectId.is_valid(user_id):
            return None
        try:
            user = await self.users_collection.find_one({"_id": ObjectId(user_id)})
            return self._public(user) if user else None
        except Exception as e:
            logger.error(f"Error getting user by ID: {e}")
            return None

    async def update_user(self, user_id: str, update_data: Dict) -> bool:
        """Update user information"""
        self._get_collections()
        if not ObjectId.is_valid(user_id):
            return False
        try:
            # Fields that must never be changed through this method
            for key in ("password", "email", "is_admin", "is_active", "_id", "created_at"):
                update_data.pop(key, None)
            if "full_name" in update_data and update_data["full_name"] is not None:
                update_data["full_name"] = update_data["full_name"].strip() or None
            if not update_data:
                return True
            update_data["updated_at"] = utcnow()
            result = await self.users_collection.update_one({"_id": ObjectId(user_id)}, {"$set": update_data})
            return result.matched_count > 0
        except Exception as e:
            logger.error(f"Error updating user: {e}")
            return False


    async def check_password(self, user_id: str, password: str) -> bool:
        """Whether `password` is this account's password (for confirming sensitive actions)."""
        self._get_collections()
        if not ObjectId.is_valid(user_id):
            return False
        user = await self.users_collection.find_one({"_id": ObjectId(user_id)}, {"password": 1})
        stored = (user or {}).get("password") or _DUMMY_HASH
        return bool(user) and await asyncio.to_thread(verify_password, password, stored)

    async def delete_account(self, user_id: str) -> Dict[str, int]:
        """
        Permanently delete an account and everything stored for it: analyses, imported chats
        (including unfinished uploads) and its article likes. Articles an admin wrote stay published.
        """
        db = get_database()
        deleted = {}
        imports = await db.chat_imports.find({"user_id": user_id}, {"_id": 1}).to_list(length=None)
        import_ids = [str(i["_id"]) for i in imports]
        if import_ids:
            deleted["chat_import_messages"] = (
                await db.chat_import_messages.delete_many({"import_id": {"$in": import_ids}})).deleted_count
        for name in ("chat_imports", "chat_analyses", "analysis_history"):
            deleted[name] = (await db[name].delete_many({"user_id": user_id})).deleted_count
        await db.blog_posts.update_many({"liked_by": user_id, "likes": {"$gt": 0}}, {"$inc": {"likes": -1}})
        await db.blog_posts.update_many({"liked_by": user_id}, {"$pull": {"liked_by": user_id}})
        if ObjectId.is_valid(user_id):
            deleted["users"] = (await db.users.delete_one({"_id": ObjectId(user_id)})).deleted_count
        logger.info(f"Deleted account {user_id}: {deleted}")
        return deleted


# Singleton instance
user_service = UserService()
