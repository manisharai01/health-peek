"""
Blog router for serving mental health blog articles.
Supports admin CRUD operations with MongoDB storage,
built-in articles (used by recommendations) and RSS feed aggregation.
"""

import asyncio
import base64
import json
import logging
from typing import Dict, Optional

from bson import ObjectId
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile

from app.core.config import settings
from app.core.database import get_database
from app.core.rate_limit import client_ip, public_read_limiter
from app.core.security import get_current_user, get_optional_user_id
from app.core.storage import storage_guard
from app.data.blog_data import get_all_blogs, get_blog_by_id, get_blogs_by_category, get_blogs_by_tag
from app.services.rss_service import fetch_mental_health_rss
from app.services.user_service import normalize_email
from app.utils.images import thumbnail_data_uri
from app.utils.serialization import utc_iso, utcnow

router = APIRouter(prefix="/blogs", tags=["blogs"])
logger = logging.getLogger(__name__)

MAX_TITLE = 200
MAX_DESCRIPTION = 1000
MAX_CONTENT = 100_000
MAX_SECTIONS_JSON = 9_000_000         # sections may embed base64 images
MAX_SECTION_IMAGE_CHARS = 2_900_000   # ~2 MB image as a data URI
MAX_CATEGORY = 60
LIST_LIMIT = 100
# The list leaves out each post's text and full-size pictures (one post can hold several MB of images):
# it shows a small cover preview, and the apps fetch the whole post when it is opened
LIST_PROJECTION = {"content": 0, "sections": 0, "liked_by": 0, "cover_image": 0}
# A post with a cover and section images: the whole request, and the sections text field on its own
MAX_POST_REQUEST_BYTES = 14 * 1024 * 1024
POST_FORM_LIMITS = {"max_part_size": MAX_SECTIONS_JSON + 1024 * 1024}


def _object_id(blog_id: str) -> ObjectId:
    if not ObjectId.is_valid(blog_id):
        raise HTTPException(status_code=404, detail="Blog not found")
    return ObjectId(blog_id)


async def _current_user_doc(current_user: dict) -> Optional[dict]:
    db = get_database()
    user_id = current_user.get("user_id")
    if user_id and ObjectId.is_valid(user_id):
        return await db.users.find_one({"_id": ObjectId(user_id)}, {"password": 0})
    return None


def _is_admin(user: Optional[dict]) -> bool:
    if not user:
        return False
    return bool(user.get("is_admin")) or normalize_email(user.get("email", "")) in settings.ADMIN_EMAILS


async def _require_admin(current_user: dict) -> dict:
    """Admins are users flagged is_admin in the database or listed in the ADMIN_EMAILS setting."""
    user = await _current_user_doc(current_user)
    if not _is_admin(user):
        raise HTTPException(status_code=403, detail="Admin access required")
    return user


def _clean_text(value: str, field: str, limit: int, required: bool = False) -> str:
    value = (value or "").strip()
    if required and not value:
        raise HTTPException(status_code=400, detail=f"{field} is required")
    if len(value) > limit:
        raise HTTPException(status_code=400, detail=f"{field} is too long (max {limit} characters)")
    return value


def _section_image(value) -> Optional[str]:
    if not isinstance(value, str) or not value:
        return None
    if value.startswith("data:image/"):
        if len(value) > MAX_SECTION_IMAGE_CHARS:
            raise HTTPException(status_code=413, detail="A section image is too large (max 2 MB per image)")
        return value
    if value.startswith(("https://", "http://")) and len(value) <= 2000:
        return value
    return None


def _parse_sections(sections_json: str) -> list:
    """Sections are [{heading, body, image?, tips?}] (image = data URI or URL)."""
    if not sections_json:
        return []
    if len(sections_json) > MAX_SECTIONS_JSON:
        raise HTTPException(status_code=413, detail="The article is too large. Use fewer or smaller images.")
    try:
        sections = json.loads(sections_json)
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="Article sections are not valid JSON")
    if not isinstance(sections, list):
        raise HTTPException(status_code=400, detail="Article sections must be a list")
    cleaned = []
    for section in sections[:50]:
        if not isinstance(section, dict):
            continue
        body = section.get("body", section.get("sectionDescription", section.get("content", "")))
        item = {
            "heading": str(section.get("heading") or "")[:MAX_TITLE],
            "body": str(body or "")[:MAX_CONTENT],
            "image": _section_image(section.get("image") or section.get("sectionImage")),
        }
        tips = section.get("tips")
        if isinstance(tips, list):
            item["tips"] = [str(t)[:500] for t in tips[:20] if str(t).strip()]
        if item["heading"] or item["body"] or item["image"]:
            cleaned.append(item)
    return cleaned


async def _read_cover(cover_image: Optional[UploadFile]) -> Optional[str]:
    if not cover_image or not cover_image.filename:
        return None
    content_type = (cover_image.content_type or "").lower()
    if not content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="Cover image must be an image file")
    img_bytes = await cover_image.read(settings.MAX_COVER_IMAGE_BYTES + 1)
    if len(img_bytes) > settings.MAX_COVER_IMAGE_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"Cover image is too large (max {settings.MAX_COVER_IMAGE_BYTES // (1024 * 1024)} MB)",
        )
    if not img_bytes:
        return None
    return f"data:{content_type};base64,{base64.b64encode(img_bytes).decode()}"


async def _cover_preview(cover: Optional[str]) -> str:
    """The list's cover picture: a small JPEG for an uploaded image ("" when there is none)."""
    if not cover:
        return ""
    if cover.startswith(("https://", "http://")):
        return cover if len(cover) <= 2000 else ""
    return await asyncio.to_thread(thumbnail_data_uri, cover)


async def backfill_cover_previews() -> None:
    """Make list previews for posts saved before previews existed (runs at startup)."""
    db = get_database()
    try:
        made = 0
        async for doc in db.blog_posts.find({"cover_thumb": {"$exists": False}}, {"cover_image": 1}):
            preview = await _cover_preview(doc.get("cover_image"))
            await db.blog_posts.update_one({"_id": doc["_id"]}, {"$set": {"cover_thumb": preview}})
            made += 1
        if made:
            logger.info(f"Made cover previews for {made} articles")
    except Exception as e:
        logger.warning(f"Could not make article cover previews: {e}")


@router.get("/rss")
async def get_rss_articles():
    """Mental-health articles from public RSS feeds (cached; curated fallback when feeds are unreachable)."""
    try:
        articles = await fetch_mental_health_rss()
        return {"success": True, "count": len(articles), "articles": articles}
    except Exception as e:
        logger.error(f"RSS fetch error: {e}")
        return {"success": True, "count": 0, "articles": []}


@router.get("/admin-posts")
async def list_admin_blogs(request: Request, user_id: Optional[str] = Depends(get_optional_user_id)):
    """
    Published articles, newest first, without their text and full-size pictures (GET
    /admin-posts/{id} has those). `liked` is set for a signed-in reader.
    """
    public_read_limiter.check(client_ip(request))
    try:
        db = get_database()
        docs = await db.blog_posts.find({}, LIST_PROJECTION).sort("created_at", -1).limit(LIST_LIMIT).to_list(LIST_LIMIT)
        ids = [doc["_id"] for doc in docs]
        liked = set()
        if user_id and ids:
            liked = {d["_id"] async for d in db.blog_posts.find({"_id": {"$in": ids}, "liked_by": user_id}, {"_id": 1})}
        # Posts that have no preview yet (saved before previews existed; the startup job adds them)
        covers = {}
        missing = [doc["_id"] for doc in docs if "cover_thumb" not in doc]
        if missing:
            covers = {d["_id"]: d.get("cover_image") async for d in db.blog_posts.find({"_id": {"$in": missing}}, {"cover_image": 1})}
        blogs = [_serialize_summary(doc, doc["_id"] in liked, covers.get(doc["_id"])) for doc in docs]
        return {"success": True, "count": len(blogs), "blogs": blogs}
    except Exception as e:
        logger.error(f"Error listing admin blogs: {e}")
        raise HTTPException(status_code=500, detail="Failed to list blogs")


@router.get("/admin-posts/{blog_id}")
async def get_admin_blog(blog_id: str, request: Request, user_id: Optional[str] = Depends(get_optional_user_id)):
    """Get a single admin blog post by ID; `liked` is set for a signed-in reader."""
    public_read_limiter.check(client_ip(request))
    oid = _object_id(blog_id)
    try:
        doc = await get_database().blog_posts.find_one({"_id": oid})
    except Exception as e:
        logger.error(f"Error fetching admin blog {blog_id}: {e}")
        raise HTTPException(status_code=500, detail="Failed to fetch blog")
    if not doc:
        raise HTTPException(status_code=404, detail="Blog not found")
    return {"success": True, "blog": _serialize_blog(doc, user_id)}


@router.post("/admin-posts", max_body_size=MAX_POST_REQUEST_BYTES, form_limits=POST_FORM_LIMITS)
async def create_blog(
    title: str = Form(...),
    description: str = Form(...),
    content: str = Form(""),
    category: str = Form("Mental Health"),
    sections_json: str = Form("[]"),
    cover_image: Optional[UploadFile] = File(None),
    current_user: dict = Depends(get_current_user),
):
    """Create a new blog post (admin only)."""
    admin = await _require_admin(current_user)
    await storage_guard.ensure_room(large=False)
    cover = await _read_cover(cover_image)
    now = utcnow()
    blog_doc = {
        "title": _clean_text(title, "Title", MAX_TITLE, required=True),
        "description": _clean_text(description, "Description", MAX_DESCRIPTION, required=True),
        "content": _clean_text(content, "Content", MAX_CONTENT),
        "category": _clean_text(category, "Category", MAX_CATEGORY) or "Mental Health",
        "sections": _parse_sections(sections_json),
        "cover_image": cover,
        "cover_thumb": await _cover_preview(cover),
        "author_id": str(admin["_id"]),
        "author_name": admin.get("full_name") or "Health Peek Team",
        "likes": 0,
        "liked_by": [],
        "created_at": now,
        "updated_at": now,
    }
    result = await get_database().blog_posts.insert_one(blog_doc)
    blog_doc["_id"] = result.inserted_id
    return {"success": True, "message": "Blog created", "blog": _serialize_blog(blog_doc)}


@router.put("/admin-posts/{blog_id}", max_body_size=MAX_POST_REQUEST_BYTES, form_limits=POST_FORM_LIMITS)
async def update_blog(
    blog_id: str,
    title: str = Form(...),
    description: str = Form(...),
    content: str = Form(""),
    category: str = Form("Mental Health"),
    sections_json: str = Form("[]"),
    cover_image: Optional[UploadFile] = File(None),
    remove_cover: bool = Form(False),
    current_user: dict = Depends(get_current_user),
):
    """Update a blog post (admin only)."""
    await _require_admin(current_user)
    await storage_guard.ensure_room(large=False)
    oid = _object_id(blog_id)
    db = get_database()

    update_data = {
        "title": _clean_text(title, "Title", MAX_TITLE, required=True),
        "description": _clean_text(description, "Description", MAX_DESCRIPTION, required=True),
        "content": _clean_text(content, "Content", MAX_CONTENT),
        "category": _clean_text(category, "Category", MAX_CATEGORY) or "Mental Health",
        "sections": _parse_sections(sections_json),
        "updated_at": utcnow(),
    }
    cover = await _read_cover(cover_image)
    if cover:
        update_data["cover_image"] = cover
        update_data["cover_thumb"] = await _cover_preview(cover)
    elif remove_cover:
        update_data["cover_image"] = None
        update_data["cover_thumb"] = ""

    result = await db.blog_posts.update_one({"_id": oid}, {"$set": update_data})
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="Blog not found")
    doc = await db.blog_posts.find_one({"_id": oid})
    return {"success": True, "message": "Blog updated", "blog": _serialize_blog(doc, current_user["user_id"])}


@router.delete("/admin-posts/{blog_id}")
async def delete_blog(blog_id: str, current_user: dict = Depends(get_current_user)):
    """Delete a blog post (admin only)."""
    await _require_admin(current_user)
    result = await get_database().blog_posts.delete_one({"_id": _object_id(blog_id)})
    if result.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Blog not found")
    return {"success": True, "message": "Blog deleted"}


@router.post("/admin-posts/{blog_id}/like")
async def like_blog(blog_id: str, current_user: dict = Depends(get_current_user)):
    """Like a blog post: one like per signed-in user (idempotent)."""
    oid = _object_id(blog_id)
    user_id = current_user["user_id"]
    db = get_database()
    await db.blog_posts.update_one(
        {"_id": oid, "liked_by": {"$ne": user_id}},
        {"$addToSet": {"liked_by": user_id}, "$inc": {"likes": 1}},
    )
    doc = await db.blog_posts.find_one({"_id": oid}, {"likes": 1})
    if not doc:
        raise HTTPException(status_code=404, detail="Blog not found")
    return {"success": True, "likes": doc.get("likes", 0), "liked": True}


@router.post("/make-admin")
async def make_admin(target_email: str = Form(...), current_user: dict = Depends(get_current_user)):
    """Promote a user to admin (admins only; the first admin comes from the ADMIN_EMAILS setting)."""
    await _require_admin(current_user)
    email = normalize_email(target_email)
    result = await get_database().users.update_one({"email": email}, {"$set": {"is_admin": True}})
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="User not found")
    return {"success": True, "message": f"{email} is now an admin"}


@router.get("/check-admin")
async def check_admin(current_user: dict = Depends(get_current_user)):
    """Check if the current user is an admin."""
    user = await _current_user_doc(current_user)
    return {"success": True, "is_admin": _is_admin(user)}


# Built-in articles (used by recommendations)

@router.get("/")
async def list_blogs(category: Optional[str] = None, tag: Optional[str] = None) -> Dict:
    """List built-in blog articles, optionally filtered."""
    if category:
        blogs = get_blogs_by_category(category)
    elif tag:
        blogs = get_blogs_by_tag(tag)
    else:
        blogs = get_all_blogs()
    return {"success": True, "count": len(blogs), "blogs": blogs}


@router.get("/{blog_id}")
async def get_blog(blog_id: str) -> Dict:
    """Get a built-in blog article by ID."""
    blog = get_blog_by_id(blog_id)
    if not blog:
        raise HTTPException(status_code=404, detail="Article not found")
    return {"success": True, "blog": blog}


def _serialize_summary(doc: dict, liked: bool, cover_fallback: Optional[str] = None) -> dict:
    """A list entry: no text or sections, and the small cover preview as `cover_image`."""
    created = doc.get("created_at") or utcnow()
    updated = doc.get("updated_at") or created
    cover = doc.get("cover_thumb")
    if cover is None:
        cover = cover_fallback
    return {
        "id": str(doc["_id"]),
        "title": doc.get("title", ""),
        "description": doc.get("description", ""),
        "category": doc.get("category", "Mental Health"),
        "cover_image": cover or None,
        "author_name": doc.get("author_name") or "Health Peek Team",
        "likes": doc.get("likes", 0),
        "liked": liked,
        "created_at": utc_iso(created),
        "updated_at": utc_iso(updated),
    }


def _serialize_blog(doc: dict, user_id: Optional[str] = None) -> dict:
    """Convert a MongoDB blog document to a JSON-safe dict (no author e-mail or liker IDs).
    `liked` says whether the given reader has liked it (False when anonymous)."""
    created = doc.get("created_at") or utcnow()
    updated = doc.get("updated_at") or created
    return {
        "id": str(doc["_id"]),
        "title": doc.get("title", ""),
        "description": doc.get("description", ""),
        "content": doc.get("content", ""),
        "category": doc.get("category", "Mental Health"),
        "sections": doc.get("sections", []),
        "cover_image": doc.get("cover_image"),
        "author_name": doc.get("author_name") or "Health Peek Team",
        "likes": doc.get("likes", 0),
        "liked": bool(user_id) and user_id in (doc.get("liked_by") or []),
        "created_at": utc_iso(created),
        "updated_at": utc_iso(updated),
    }
