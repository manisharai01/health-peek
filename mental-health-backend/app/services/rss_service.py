"""
RSS feed service for fetching mental health articles from public RSS feeds.
Feeds are fetched concurrently and cached in memory; curated articles are used
when no feed can be reached.
"""

import asyncio
import hashlib
import html
import logging
import re
import time
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from datetime import datetime, timezone
from typing import Dict, List, Optional

import httpx

logger = logging.getLogger(__name__)

CACHE_TTL_SECONDS = 60 * 60          # refresh at most once an hour
FAILURE_RETRY_SECONDS = 10 * 60      # after all feeds failed, retry after 10 minutes
FEED_TIMEOUT_SECONDS = 10.0
MAX_FEED_BYTES = 3 * 1024 * 1024
MAX_PER_FEED = 4
MAX_ARTICLES = 12
USER_AGENT = "Mozilla/5.0 (compatible; HealthPeekRSS/1.0; +https://github.com/)"

# Public mental-health feeds (verified to serve RSS to server-side clients).
# General-news feeds are filtered to items that are actually about mental health
# (require_keywords: "title" = a topic keyword must be in the title, "text" = title or summary).
RSS_FEEDS = [
    {
        "url": "https://www.mindful.org/feed/",
        "source": "Mindful",
        "default_image": "https://images.unsplash.com/photo-1506126613408-eca07ce68773?w=400&h=250&fit=crop",
        "require_keywords": None,
    },
    {
        "url": "https://www.sciencedaily.com/rss/mind_brain/mental_health.xml",
        "source": "ScienceDaily",
        "default_image": "https://images.unsplash.com/photo-1559757175-5700dde675bc?w=400&h=250&fit=crop",
        "require_keywords": "text",
    },
    {
        "url": "https://www.theguardian.com/society/mental-health/rss",
        "source": "The Guardian",
        "default_image": "https://images.unsplash.com/photo-1493836512676-0800544c5f6b?w=400&h=250&fit=crop",
        "require_keywords": "title",
    },
    {
        "url": "https://kffhealthnews.org/topics/mental-health/feed/",
        "source": "KFF Health News",
        "default_image": "https://images.unsplash.com/photo-1544027993-37dbfe43562a?w=400&h=250&fit=crop",
        "require_keywords": "title",
    },
    {
        "url": "https://tinybuddha.com/feed/",
        "source": "Tiny Buddha",
        "default_image": "https://images.unsplash.com/photo-1529156069898-49953e39b3ac?w=400&h=250&fit=crop",
        "require_keywords": None,
    },
]

# Items must mention one of these (for general-news feeds) ...
TOPIC_KEYWORDS = (
    "mental", "anxiety", "anxious", "depress", "stress", "wellbeing", "well-being", "wellness", "therap",
    "mindful", "meditat", "mood", "sleep", "lonel", "trauma", "psycholog", "psychiatr", "adhd", "burnout",
    "emotion", "self-care", "resilien", "grief", "panic", "ocd", "bipolar", "counsel",
)
# ... and must not be about these (safe-messaging: news about suicide or violence can harm vulnerable readers)
EXCLUDE_KEYWORDS = (
    "suicid", "self-harm", "self harm", "overdose", "murder", "killed", "shooting", "abortion", "rape",
    "assault", "massacre",
)
# General-news feeds also file celebrity, fashion and sex pieces under mental health: keep the feed on topic
OFF_TOPIC_CATEGORIES = {
    "fashion", "sex", "film", "music", "television", "television & radio", "tv and radio", "celebrity",
    "sport", "football", "books", "games", "travel", "food", "politics", "crime", "money",
}
_OFF_TOPIC_TITLE = re.compile(r"\bsex(?:ual|ually|uality)?\b", re.IGNORECASE)

NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "media": "http://search.yahoo.com/mrss/",
    "content": "http://purl.org/rss/1.0/modules/content/",
    "dc": "http://purl.org/dc/elements/1.1/",
}

# Fallback curated articles when RSS feeds fail
FALLBACK_ARTICLES = [
    {
        "id": "fallback-1",
        "title": "Understanding Anxiety: Causes, Symptoms, and Coping Strategies",
        "summary": "Anxiety is one of the most common mental health conditions. Learn about its causes, recognize the symptoms, and discover evidence-based coping strategies to manage anxiety effectively in daily life.",
        "image": "https://images.unsplash.com/photo-1544027993-37dbfe43562a?w=400&h=250&fit=crop",
        "url": "https://www.helpguide.org/mental-health/anxiety/anxiety-disorders-and-anxiety-attacks",
        "source": "HelpGuide",
        "category": "Anxiety",
        "published": "2025-12-01T10:00:00Z",
    },
    {
        "id": "fallback-2",
        "title": "The Science of Mindfulness: How Meditation Changes Your Brain",
        "summary": "Research shows that regular mindfulness meditation can physically change brain structure. Discover how just 10 minutes daily can reduce stress, improve focus, and enhance emotional well-being.",
        "image": "https://images.unsplash.com/photo-1506126613408-eca07ce68773?w=400&h=250&fit=crop",
        "url": "https://www.psychologytoday.com/us/basics/mindfulness",
        "source": "Psychology Today",
        "category": "Mindfulness",
        "published": "2025-11-28T09:00:00Z",
    },
    {
        "id": "fallback-3",
        "title": "Building Resilience: Bouncing Back from Life's Challenges",
        "summary": "Resilience isn't about avoiding stress but about learning to thrive despite it. Explore practical techniques to strengthen your mental resilience and face challenges with confidence.",
        "image": "https://images.unsplash.com/photo-1559757175-5700dde675bc?w=400&h=250&fit=crop",
        "url": "https://www.apa.org/topics/resilience",
        "source": "American Psychological Association",
        "category": "Resilience",
        "published": "2025-11-25T14:00:00Z",
    },
    {
        "id": "fallback-4",
        "title": "Depression: Recognizing the Signs and Seeking Help",
        "summary": "Depression affects millions worldwide. Understanding the difference between sadness and clinical depression is crucial. Learn when to seek professional help and what treatments are available.",
        "image": "https://images.unsplash.com/photo-1493836512676-0800544c5f6b?w=400&h=250&fit=crop",
        "url": "https://www.nhs.uk/mental-health/conditions/depression-in-adults/overview/",
        "source": "NHS",
        "category": "Depression",
        "published": "2025-11-20T11:00:00Z",
    },
    {
        "id": "fallback-5",
        "title": "The Power of Sleep: How Rest Affects Mental Health",
        "summary": "Quality sleep is foundational to mental well-being. Explore the connection between sleep and mental health, and learn practical sleep hygiene tips for a restful night.",
        "image": "https://images.unsplash.com/photo-1541781774459-bb2af2f05b55?w=400&h=250&fit=crop",
        "url": "https://www.sleepfoundation.org/mental-health",
        "source": "Sleep Foundation",
        "category": "Wellness",
        "published": "2025-11-18T08:00:00Z",
    },
    {
        "id": "fallback-6",
        "title": "Social Connection and Mental Health: Why Relationships Matter",
        "summary": "Human beings are social creatures. Strong social bonds protect against depression and anxiety. Discover how to nurture meaningful relationships for better mental health.",
        "image": "https://images.unsplash.com/photo-1529156069898-49953e39b3ac?w=400&h=250&fit=crop",
        "url": "https://www.helpguide.org/relationships/social-connection/social-support-for-stress-relief",
        "source": "HelpGuide",
        "category": "Relationships",
        "published": "2025-11-15T13:00:00Z",
    },
    {
        "id": "fallback-7",
        "title": "Stress Management Techniques That Actually Work",
        "summary": "Chronic stress can wreak havoc on your body and mind. From progressive muscle relaxation to cognitive reframing, discover proven techniques to manage stress effectively.",
        "image": "https://images.unsplash.com/photo-1545205597-3d9d02c29597?w=400&h=250&fit=crop",
        "url": "https://www.who.int/news-room/questions-and-answers/item/stress",
        "source": "World Health Organization",
        "category": "Stress",
        "published": "2025-11-12T10:00:00Z",
    },
    {
        "id": "fallback-8",
        "title": "Five Steps to Mental Wellbeing",
        "summary": "Connecting with others, being active, learning new skills, giving to others and paying attention to the present moment can all improve your mental wellbeing.",
        "image": "https://images.unsplash.com/photo-1600618528240-fb9fc964b853?w=400&h=250&fit=crop",
        "url": "https://www.nhs.uk/mental-health/self-help/guides-tools-and-activities/five-steps-to-mental-wellbeing/",
        "source": "NHS",
        "category": "Self-Care",
        "published": "2025-11-10T09:00:00Z",
    },
    {
        "id": "fallback-9",
        "title": "Cognitive Behavioral Therapy: A Beginner's Guide",
        "summary": "CBT is one of the most effective therapeutic approaches. Learn the core principles, common techniques, and how CBT can help you change negative thought patterns.",
        "image": "https://images.unsplash.com/photo-1573497620053-ea5300f94f21?w=400&h=250&fit=crop",
        "url": "https://www.verywellmind.com/what-is-cognitive-behavior-therapy-2795747",
        "source": "Verywell Mind",
        "category": "Therapy",
        "published": "2025-11-08T12:00:00Z",
    },
]

_cache: Dict[str, object] = {"articles": None, "expires": 0.0}
_cache_lock: Optional[asyncio.Lock] = None
_refresh_task: Optional[asyncio.Task] = None


def _clean_html(text: str) -> str:
    """Strip HTML tags and entities from text."""
    if not text:
        return ""
    clean = re.sub(r"<[^>]+>", " ", text)
    clean = html.unescape(clean)
    return re.sub(r"\s+", " ", clean).strip()


def _extract_image_from_content(content: str) -> Optional[str]:
    """Try to extract an image URL from HTML content."""
    if not content:
        return None
    match = re.search(r'<img[^>]+src=["\']([^"\']+)["\']', content)
    if match:
        return html.unescape(match.group(1))
    match = re.search(r'url=["\']([^"\']+\.(?:jpg|jpeg|png|webp|gif))["\']', content, re.IGNORECASE)
    return match.group(1) if match else None


def _truncate(text: str, max_words: int = 35) -> str:
    """Truncate text to max_words."""
    words = text.split()
    if len(words) <= max_words:
        return text
    return " ".join(words[:max_words]) + "..."


def _first(item: ET.Element, *paths: str) -> Optional[ET.Element]:
    """First matching child. (Elements without children are falsy, so `a or b` cannot be used.)"""
    for path in paths:
        element = item.find(path, NS)
        if element is not None:
            return element
    return None


def _text(element: Optional[ET.Element]) -> str:
    return (element.text or "").strip() if element is not None else ""


def _iso_date(raw: str) -> str:
    if not raw:
        return ""
    try:
        dt = parsedate_to_datetime(raw)
    except (TypeError, ValueError, IndexError):
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except ValueError:
            return raw
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_feed(xml_text: str, feed: dict) -> List[Dict]:
    """Parse an RSS 2.0 or Atom document into article dicts."""
    articles: List[Dict] = []
    root = ET.fromstring(xml_text)
    items = root.findall(".//item") or root.findall(".//atom:entry", NS)

    for item in items:
        if len(articles) >= MAX_PER_FEED:
            break
        title = _clean_html(_text(_first(item, "title", "atom:title")))
        if not title:
            continue

        link_el = _first(item, "link", "atom:link")
        link = ""
        if link_el is not None:
            link = (link_el.text or link_el.get("href", "") or "").strip()
        if not link.startswith(("http://", "https://")):
            continue

        desc_el = _first(item, "description", "atom:summary", "content:encoded", "atom:content")
        raw_desc = desc_el.text if desc_el is not None and desc_el.text else ""
        full_text = _clean_html(raw_desc)
        haystack = f"{title} {full_text}".lower()
        if any(word in haystack for word in EXCLUDE_KEYWORDS) or _OFF_TOPIC_TITLE.search(title):
            continue
        cat_el = _first(item, "category", "atom:category")
        category = ""
        if cat_el is not None:
            category = (cat_el.text or cat_el.get("term", "") or "").strip()
        if category.lower() in OFF_TOPIC_CATEGORIES:
            continue
        mode = feed.get("require_keywords")
        if mode:
            scope = title.lower() if mode == "title" else haystack
            if not any(word in scope for word in TOPIC_KEYWORDS):
                continue
        summary = _truncate(full_text)

        image = None
        media_el = _first(item, "media:content", "media:thumbnail", "media:group/media:content")
        if media_el is not None:
            image = media_el.get("url")
        if not image:
            enclosure = item.find("enclosure")
            if enclosure is not None and "image" in (enclosure.get("type") or ""):
                image = enclosure.get("url")
        if not image:
            encoded = _text(_first(item, "content:encoded"))
            image = _extract_image_from_content(encoded) or _extract_image_from_content(raw_desc)
        if not image or not image.startswith(("http://", "https://")):
            image = feed["default_image"]

        published = _iso_date(_text(_first(item, "pubDate", "atom:published", "atom:updated", "dc:date")))

        article_id = hashlib.md5(f"{feed['source']}-{link}".encode()).hexdigest()[:12]
        articles.append({
            "id": f"rss-{article_id}",
            "title": title,
            "summary": summary or "Click to read the full article.",
            "image": image,
            "url": link,
            "source": feed["source"],
            "category": _clean_html(category)[:40] or "Mental Health",
            "published": published,
        })
    return articles


async def _fetch_single_feed(client: httpx.AsyncClient, feed: dict) -> List[Dict]:
    """Fetch and parse a single RSS/Atom feed (never raises)."""
    try:
        resp = await client.get(feed["url"], timeout=FEED_TIMEOUT_SECONDS, follow_redirects=True)
        if resp.status_code != 200 or len(resp.content) > MAX_FEED_BYTES:
            logger.info(f"Feed {feed['source']} unavailable (HTTP {resp.status_code})")
            return []
        return _parse_feed(resp.text, feed)
    except Exception as e:
        logger.warning(f"Failed to fetch feed {feed['url']}: {e}")
        return []


async def _fetch_all() -> List[Dict]:
    async with httpx.AsyncClient(headers={"User-Agent": USER_AGENT,
                                          "Accept": "application/rss+xml, application/xml;q=0.9, */*;q=0.8"}) as client:
        results = await asyncio.gather(*(_fetch_single_feed(client, feed) for feed in RSS_FEEDS))

    seen_titles = set()
    unique: List[Dict] = []
    for articles in results:
        for article in articles:
            key = article["title"].lower().strip()
            if key not in seen_titles:
                seen_titles.add(key)
                unique.append(article)
    unique.sort(key=lambda a: a.get("published") or "", reverse=True)
    return unique[:MAX_ARTICLES]


async def _refresh() -> List[Dict]:
    global _cache_lock
    if _cache_lock is None:
        _cache_lock = asyncio.Lock()
    async with _cache_lock:
        cached = _cache.get("articles")
        if cached is not None and time.monotonic() < float(_cache["expires"]):
            return cached  # type: ignore[return-value]
        articles = await _fetch_all()
        if articles:
            _cache.update(articles=articles, expires=time.monotonic() + CACHE_TTL_SECONDS)
            return articles
        logger.info("All RSS feeds failed, returning %s articles", "cached" if cached else "fallback")
        stale = cached if cached else FALLBACK_ARTICLES
        _cache.update(articles=stale, expires=time.monotonic() + FAILURE_RETRY_SECONDS)
        return stale  # type: ignore[return-value]


def _schedule_refresh() -> None:
    global _refresh_task
    if _refresh_task is None or _refresh_task.done():
        _refresh_task = asyncio.create_task(_refresh())


async def fetch_mental_health_rss() -> List[Dict]:
    """
    Articles from mental-health RSS feeds. Served from an in-memory cache; once the cache is older
    than an hour the stale copy is returned immediately and refreshed in the background.
    Falls back to curated articles when no feed can be reached.
    """
    cached = _cache.get("articles")
    if cached is not None:
        if time.monotonic() >= float(_cache["expires"]):
            _schedule_refresh()
        return cached  # type: ignore[return-value]
    return await _refresh()


async def warm_cache() -> None:
    """Fill the cache in the background at startup (never raises)."""
    try:
        await fetch_mental_health_rss()
    except Exception as e:  # pragma: no cover - network failures are already handled
        logger.warning(f"RSS warm-up failed: {e}")


def clear_cache() -> None:
    _cache.update(articles=None, expires=0.0)
