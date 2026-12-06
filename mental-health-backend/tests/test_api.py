"""End-to-end API flows against an in-memory database (see conftest.py)."""
import io
import time
from datetime import datetime, timedelta, timezone

import pytest

from app.core.config import settings
from app.services import rss_service
from app.services.companion_service import companion_service
from app.services.voice_service import voice_service
from tests.conftest import auth_headers, register


def _recent_whatsapp_chat(days: int = 3, per_day: int = 6) -> str:
    """A WhatsApp (Android, DD/MM, 12h) export with messages over the last few days."""
    lines = []
    texts_you = ["I'm feeling really stressed about work", "thanks yaar, that helps a lot",
                 "had a great evening with family", "I can't sleep again", "ok see you", "love you guys ❤️"]
    texts_other = ["How was your day?", "Don't worry, you've got this!", "Want to grab coffee?",
                   "That sounds tough", "Haha nice", "Good night!"]
    now = datetime.now()
    for d in range(days, 0, -1):
        day = now - timedelta(days=d)
        for i in range(per_day):
            ts = day.replace(hour=9 + i, minute=5, second=0)
            stamp = ts.strftime("%d/%m/%Y, %I:%M %p").lower().lstrip("0")
            sender, text = ("Asha Rao", texts_you[i % 6]) if i % 2 == 0 else ("Rahul", texts_other[i % 6])
            lines.append(f"{stamp} - {sender}: {text}")
    return "\n".join(lines) + "\n"


# ── Health & auth ────────────────────────────────────────────────────────────

def test_health_and_root(client):
    health = client.get("/health").json()
    assert health["status"] == "healthy"
    assert health["sentiment_engine"] == "vader+lexicon"
    assert client.get("/").status_code == 200


def test_register_login_me_profile(client):
    data = register(client, email="Mixed.Case@Example.com")
    assert data["user"]["email"] == "mixed.case@example.com"
    assert data["expires_in"] > 0

    # duplicate (case-insensitive)
    dup = client.post("/auth/register", json={"email": "mixed.case@example.com", "password": "secret123"})
    assert dup.status_code == 400 and "already exists" in dup.json()["detail"]

    bad = client.post("/auth/login", json={"email": "mixed.case@example.com", "password": "wrong-password"})
    assert bad.status_code == 401

    login = client.post("/auth/login", json={"email": "MIXED.CASE@example.com", "password": "secret123"})
    assert login.status_code == 200
    headers = auth_headers(login.json()["access_token"])

    me = client.get("/auth/me", headers=headers).json()
    assert me["email"] == "mixed.case@example.com" and me["is_admin"] is False
    assert me["created_at"].endswith("Z") or "+00:00" in me["created_at"]

    updated = client.put("/auth/profile", headers=headers, json={"full_name": "  New Name  "})
    assert updated.status_code == 200 and updated.json()["full_name"] == "New Name"

    assert client.post("/auth/profile-image", headers=headers, json={"profile_image": "not-an-image"}).status_code == 400
    ok = client.post("/auth/profile-image", headers=headers, json={"profile_image": "data:image/png;base64,iVBORw0KGgo="})
    assert ok.status_code == 200
    assert client.get("/auth/me", headers=headers).json()["profile_image"].startswith("data:image/png")
    assert client.get("/auth/validate-token", headers=headers).json()["valid"] is True


def test_validation_errors_have_readable_detail(client):
    resp = client.post("/auth/register", json={"email": "a@example.com", "password": "123"})
    assert resp.status_code == 422
    assert isinstance(resp.json()["detail"], str) and "Password" in resp.json()["detail"]


def test_protected_endpoints_need_a_valid_token(client):
    assert client.get("/auth/me").status_code in (401, 403)
    assert client.get("/auth/me", headers=auth_headers("garbage")).status_code == 401
    assert client.get("/dashboard/stats").status_code in (401, 403)


def test_login_rate_limit(client):
    register(client)
    codes = [client.post("/auth/login", json={"email": "user@example.com", "password": "nope-nope"}).status_code
             for _ in range(11)]
    assert codes[:10] == [401] * 10 and codes[10] == 429


def test_removed_debug_endpoints_are_gone(client, user):
    assert client.get("/auth/users/list", headers=user["headers"]).status_code == 404
    assert client.get("/auth/debug/database", headers=user["headers"]).status_code == 404
    assert client.post("/analyze", json={"message": "hi"}).status_code in (404, 405)


# ── Single-message analysis & history ─────────────────────────────────────────

def test_analyze_history_and_delete(client, user):
    h = user["headers"]
    pos = client.post("/analysis/analyze", headers=h, json={"message": "I am so happy today!"}).json()
    assert pos["sentiment"] == "positive" and pos["risk"]["level"] == "none" and pos["support_resources"] == []
    assert pos["scores"]["compound"] > 0

    crisis = client.post("/analysis/analyze", headers=h, json={"message": "I want to die"}).json()
    assert crisis["sentiment"] == "negative" and crisis["risk"]["level"] == "high"
    assert any("Tele-MANAS" in r["name"] for r in crisis["support_resources"])

    hinglish = client.post("/analysis/analyze", headers=h, json={"message": "yaar bahut bura laga"}).json()
    assert hinglish["sentiment"] == "negative" and hinglish["language"] == "hinglish"

    assert client.post("/analysis/analyze", headers=h, json={"message": "   "}).status_code == 400

    history = client.get("/analysis/history?limit=2", headers=h).json()
    assert history["total"] == 3 and len(history["analyses"]) == 2
    assert history["analyses"][0]["timestamp"].endswith("Z")

    one = client.get(f"/analysis/history/{pos['analysis_id']}", headers=h)
    assert one.status_code == 200 and one.json()["message"] == "I am so happy today!"
    assert client.get("/analysis/history/not-an-id", headers=h).status_code == 404
    assert client.delete(f"/analysis/history/{pos['analysis_id']}", headers=h).status_code == 200
    assert client.get(f"/analysis/history/{pos['analysis_id']}", headers=h).status_code == 404

    # another user cannot see or delete my analyses
    other = auth_headers(register(client, email="other@example.com")["access_token"])
    assert client.get(f"/analysis/history/{crisis['analysis_id']}", headers=other).status_code == 404
    assert client.get("/analysis/history", headers=other).json()["total"] == 0


def test_delete_history_by_local_date(client, user):
    h = user["headers"]
    client.post("/analysis/analyze", headers=h, json={"message": "first message"})
    client.post("/analysis/analyze", headers=h, json={"message": "second message"})
    ist_today = (datetime.now(timezone.utc) + timedelta(minutes=330)).strftime("%Y-%m-%d")
    resp = client.delete(f"/analysis/history/by-date/{ist_today}?tz_offset=-330", headers=h)
    assert resp.status_code == 200 and resp.json()["deleted_count"] == 2
    assert client.delete("/analysis/history/by-date/31-12-2025", headers=h).status_code in (400, 422)


def test_analyze_bulk(client, user):
    resp = client.post("/analysis/analyze-bulk", headers=user["headers"],
                       json={"messages": ["great news!", "I feel awful", "meeting at 5"]})
    assert resp.status_code == 200
    sentiments = [r["sentiment"] for r in resp.json()["results"]]
    assert sentiments == ["positive", "negative", "neutral"]


def test_languages_endpoint(client):
    data = client.get("/analysis/languages").json()
    assert data


# ── Chat import ──────────────────────────────────────────────────────────────

def test_chat_preview_and_single_shot_import(client, user):
    h = user["headers"]
    chat = _recent_whatsapp_chat()
    preview = client.post("/analysis/import-chat/preview", headers=h, json={"content": chat}).json()
    assert preview["format_detected"] == "whatsapp"
    assert {p["name"] for p in preview["participants"]} == {"Asha Rao", "Rahul"}
    assert preview.get("suggested_user") == "Asha Rao"

    resp = client.post("/analysis/import-chat", headers=h,
                       json={"content": chat, "current_user_name": "asha rao", "tz_offset": -330})
    assert resp.status_code == 200, resp.text
    result = resp.json()
    assert result["total_messages_analyzed"] == 18
    assert result["summary"]["your_name"] == "Asha Rao"
    # your 9 messages minus the 3 short neutral ones ("ok see you") that carry no signal
    assert result["summary"]["saved_to_dashboard"] == 6

    stats = client.get("/dashboard/stats?time_range=7d&tz_offset=-330", headers=h).json()
    assert stats["totalAnalyses"] == 6 and stats["sourceBreakdown"]["chat_import"] == 6
    # imported messages do not appear in the single-message history
    assert client.get("/analysis/history", headers=h).json()["total"] == 0

    chats = client.get("/analysis/chat-history", headers=h).json()
    assert chats["total"] == 1
    chat_id = chats["analyses"][0]["id"] if "id" in chats["analyses"][0] else chats["analyses"][0]["_id"]
    detail = client.get(f"/analysis/chat-history/{chat_id}", headers=h)
    assert detail.status_code == 200
    assert client.delete(f"/analysis/chat-history/{chat_id}", headers=h).status_code == 200
    assert client.get("/dashboard/stats?time_range=7d", headers=h).json()["totalAnalyses"] == 0
    assert client.get("/analysis/chat-history/not-an-id", headers=h).status_code == 404


def test_chunked_chat_import(client, user):
    h = user["headers"]
    lines = _recent_whatsapp_chat(days=4, per_day=6).splitlines(keepends=True)
    part1, part2 = "".join(lines[:12]), "".join(lines[12:])

    start = client.post("/analysis/import-chat/start", headers=h,
                        json={"current_user_name": "Asha Rao", "tz_offset": -330}).json()
    import_id = start["import_id"]
    assert client.post(f"/analysis/import-chat/{import_id}/chunk", headers=h,
                       json={"index": 1, "content": part2}).status_code == 409   # part 0 first
    assert client.post(f"/analysis/import-chat/{import_id}/chunk", headers=h,
                       json={"index": 0, "content": part1}).json()["messages"] == 12
    assert client.post(f"/analysis/import-chat/{import_id}/chunk", headers=h,
                       json={"index": 1, "content": part2}).json()["messages"] == 12
    assert client.post(f"/analysis/import-chat/{import_id}/finish", headers=h).json()["status"] in ("processing", "done")

    status = {}
    for _ in range(100):
        status = client.get(f"/analysis/import-chat/{import_id}", headers=h).json()
        if status["status"] in ("done", "failed"):
            break
        time.sleep(0.1)
    assert status["status"] == "done", status
    assert status["result"]["total_messages_analyzed"] == 24
    assert status["result"]["summary"]["saved_to_dashboard"] == 8


def test_import_with_unparseable_content_fails_gracefully(client, user):
    h = user["headers"]
    start = client.post("/analysis/import-chat/start", headers=h, json={}).json()
    client.post(f"/analysis/import-chat/{start['import_id']}/chunk", headers=h,
                json={"index": 0, "content": "just some text without any structure at all"})
    finish = client.post(f"/analysis/import-chat/{start['import_id']}/finish", headers=h).json()
    if finish["status"] == "failed":
        status = client.get(f"/analysis/import-chat/{start['import_id']}", headers=h).json()
        assert status["status"] == "failed" and status["error"]


# ── Dashboard, export, reports, suggestions ───────────────────────────────────

def _seed_messages(client, headers):
    for message in ["I am so happy today!", "Feeling low and tired", "I'm really stressed about exams",
                    "Had a great time with friends", "ok", "I feel so lonely", "thanks a lot, you're the best"]:
        assert client.post("/analysis/analyze", headers=headers, json={"message": message}).status_code == 200


def test_dashboard_stats_trends_export(client, user):
    h = user["headers"]
    empty = client.get("/dashboard/stats", headers=h).json()
    assert empty["isEmpty"] is True and empty["totalAnalyses"] == 0

    _seed_messages(client, h)
    stats = client.get("/dashboard/stats?time_range=30d&tz_offset=-330", headers=h).json()
    assert stats["totalAnalyses"] == 7 and stats["isEmpty"] is False
    assert 0 <= stats["wellbeingScore"] <= 10
    assert stats["riskLevel"] in ("Low", "Medium", "High")
    assert sum(stats["sentimentDistribution"].values()) == 7
    assert all(e["emotion"] != "neutral" for e in stats["topEmotions"])

    trends = client.get("/dashboard/mood-trends?time_range=7d&tz_offset=-330", headers=h).json()
    assert trends["totalDataPoints"] == 1
    point = trends["trends"][0]
    assert point["positive"] + point["negative"] + point["neutral"] == 7

    for time_range in ("7d", "30d", "90d", "all"):
        assert client.get(f"/dashboard/stats?time_range={time_range}", headers=h).status_code == 200
    assert client.get("/dashboard/stats?time_range=1y", headers=h).status_code == 422

    export_json = client.get("/dashboard/export?time_range=all&format=json", headers=h).json()
    assert export_json["total_records"] == 7
    export_csv = client.get("/dashboard/export?time_range=30d&format=csv", headers=h).json()
    assert export_csv["format"] == "csv" and len(export_csv["data"]) == 7
    assert set(export_csv["data"][0]) == {"timestamp", "message", "sentiment", "confidence", "compound",
                                          "top_emotion", "source"}


def test_dashboard_risk_is_high_when_a_message_mentions_suicide(client, user):
    h = user["headers"]
    for message in ["I am so happy today!", "Had a great time with friends", "thanks a lot, you're the best",
                    "Feeling proud of myself for finishing the project", "I don't want to live anymore"]:
        assert client.post("/analysis/analyze", headers=h, json={"message": message}).status_code == 200
    stats = client.get("/dashboard/stats?time_range=30d", headers=h).json()
    assert stats["wellbeingScore"] >= 6.5          # the average mood alone would say "Low"
    assert stats["riskLevel"] == "High"
    assert "1 message in this period" in stats["description"] and "self-harm" in stats["description"]


def test_dashboard_risk_ignores_hyperbole(client, user):
    h = user["headers"]
    for message in ["I am so happy today!", "Had a great time with friends", "dying of laughter 😂",
                    "Feeling proud of myself for finishing the project"]:
        assert client.post("/analysis/analyze", headers=h, json={"message": message}).status_code == 200
    assert client.get("/dashboard/stats?time_range=30d", headers=h).json()["riskLevel"] == "Low"


@pytest.mark.parametrize("kind", ["personal", "clinical", "charts"])
def test_pdf_reports(client, user, kind):
    h = user["headers"]
    assert client.get(f"/dashboard/reports/{kind}?time_range=30d", headers=h).status_code == 404
    _seed_messages(client, h)
    client.post("/analysis/analyze", headers=h, json={"message": "I want to die <b>&</b>"})
    resp = client.get(f"/dashboard/reports/{kind}?time_range=30d&tz_offset=-330", headers=h)
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "application/pdf"
    assert "attachment; filename=" in resp.headers["content-disposition"]
    assert resp.content.startswith(b"%PDF")


def test_cors_exposes_content_disposition(client, user):
    _seed_messages(client, user["headers"])
    resp = client.get("/dashboard/reports/charts?time_range=30d",
                      headers={**user["headers"], "Origin": "https://example.github.io"})
    assert resp.status_code == 200
    assert "content-disposition" in resp.headers.get("access-control-expose-headers", "").lower()


def test_suggestions(client, user):
    h = user["headers"]
    starter = client.get("/dashboard/suggestions", headers=h).json()
    assert starter["basedOnAnalysis"] is False and starter["suggestions"]

    client.post("/analysis/analyze", headers=h, json={"message": "I don't want to live anymore"})
    _seed_messages(client, h)
    data = client.get("/dashboard/suggestions", headers=h).json()
    assert data["basedOnAnalysis"] is True
    assert data["suggestions"][0]["priority"] == "critical"
    assert "14416" in data["suggestions"][0]["description"]
    for s in data["suggestions"]:
        assert s.get("blog_id") or s.get("external_url")


# ── Blogs ─────────────────────────────────────────────────────────────────────

def test_builtin_blogs(client):
    blogs = client.get("/blogs/").json()
    assert blogs["count"] >= 6
    assert client.get("/blogs/cognitive-restructuring").json()["blog"]["id"] == "cognitive-restructuring"
    assert client.get("/blogs/does-not-exist").status_code == 404


def test_admin_blog_crud_and_likes(client, user, admin):
    # non-admins cannot publish or promote
    form = {"title": "Coping with exam stress", "description": "Practical tips", "content": "Breathe.",
            "category": "Stress", "sections_json": '[{"heading": "Tip 1", "body": "Sleep", "tips": ["a", "b"]}]'}
    assert client.post("/blogs/admin-posts", headers=user["headers"], data=form).status_code == 403
    assert client.post("/blogs/make-admin", headers=user["headers"], data={"target_email": "user@example.com"}).status_code == 403
    assert client.get("/blogs/check-admin", headers=admin["headers"]).json()["is_admin"] is True
    assert client.get("/blogs/check-admin", headers=user["headers"]).json()["is_admin"] is False

    png = b"\x89PNG\r\n\x1a\n" + b"0" * 100
    created = client.post("/blogs/admin-posts", headers=admin["headers"], data=form,
                          files={"cover_image": ("cover.png", io.BytesIO(png), "image/png")})
    assert created.status_code == 200, created.text
    blog = created.json()["blog"]
    assert blog["author_name"] == "Site Admin" and "author_email" not in blog
    assert blog["cover_image"].startswith("data:image/png;base64,")
    assert blog["sections"][0] == {"heading": "Tip 1", "body": "Sleep", "image": None, "tips": ["a", "b"]}

    listed = client.get("/blogs/admin-posts").json()["blogs"]
    assert len(listed) == 1 and "liked_by" not in listed[0] and "author_email" not in listed[0]
    assert listed[0]["liked"] is False and blog["liked"] is False

    blog_id = blog["id"]
    assert client.post(f"/blogs/admin-posts/{blog_id}/like").status_code in (401, 403)
    first = client.post(f"/blogs/admin-posts/{blog_id}/like", headers=user["headers"]).json()
    again = client.post(f"/blogs/admin-posts/{blog_id}/like", headers=user["headers"]).json()
    assert first == {"success": True, "likes": 1, "liked": True} and again["likes"] == 1

    def liked_as(headers=None):
        """(list, detail) `liked` flags for one reader; liker IDs are never exposed."""
        in_list = client.get("/blogs/admin-posts", headers=headers).json()["blogs"][0]
        detail = client.get(f"/blogs/admin-posts/{blog_id}", headers=headers)
        assert detail.status_code == 200, detail.text
        assert "liked_by" not in in_list and "liked_by" not in detail.json()["blog"]
        return in_list["liked"], detail.json()["blog"]["liked"]

    # each reader sees their own like; anonymous readers and stale tokens get liked=False, not a 401
    assert liked_as(user["headers"]) == (True, True)
    assert liked_as(admin["headers"]) == (False, False)
    assert liked_as() == (False, False)
    assert liked_as(auth_headers("not-a-valid-token")) == (False, False)
    assert client.post(f"/blogs/admin-posts/{blog_id}/like", headers=admin["headers"]).json()["likes"] == 2
    assert liked_as(admin["headers"]) == (True, True)

    updated = client.put(f"/blogs/admin-posts/{blog_id}", headers=admin["headers"],
                         data={**form, "title": "Updated title", "remove_cover": "true"})
    assert updated.status_code == 200
    assert updated.json()["blog"]["title"] == "Updated title" and updated.json()["blog"]["cover_image"] is None
    assert updated.json()["blog"]["likes"] == 2 and updated.json()["blog"]["liked"] is True

    too_big = b"0" * (settings.MAX_COVER_IMAGE_BYTES + 10)
    resp = client.post("/blogs/admin-posts", headers=admin["headers"], data=form,
                       files={"cover_image": ("big.png", io.BytesIO(too_big), "image/png")})
    assert resp.status_code == 413
    assert client.post("/blogs/admin-posts", headers=admin["headers"],
                       data={**form, "title": "   "}).status_code == 400

    assert client.get("/blogs/admin-posts/not-an-id").status_code == 404
    assert client.post("/blogs/admin-posts/not-an-id/like", headers=user["headers"]).status_code == 404
    assert client.delete(f"/blogs/admin-posts/{blog_id}", headers=user["headers"]).status_code == 403
    assert client.delete(f"/blogs/admin-posts/{blog_id}", headers=admin["headers"]).status_code == 200
    assert client.get(f"/blogs/admin-posts/{blog_id}").status_code == 404

    promoted = client.post("/blogs/make-admin", headers=admin["headers"], data={"target_email": "USER@example.com"})
    assert promoted.status_code == 200
    assert client.get("/blogs/check-admin", headers=user["headers"]).json()["is_admin"] is True


def test_rss_falls_back_to_curated_articles(client, monkeypatch):
    async def no_feeds():
        return []
    monkeypatch.setattr(rss_service, "_fetch_all", no_feeds)
    rss_service.clear_cache()
    data = client.get("/blogs/rss").json()
    rss_service.clear_cache()
    assert data["success"] is True and data["count"] == len(rss_service.FALLBACK_ARTICLES)
    assert all(a["url"].startswith("https://") for a in data["articles"])


def test_rss_feed_parsing_filters_and_fields():
    xml = """<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>
      <item><title>New study on anxiety &amp; sleep</title><link>https://example.org/a</link>
        <description>&lt;p&gt;Researchers found &lt;b&gt;better sleep&lt;/b&gt; helps.&lt;/p&gt;</description>
        <pubDate>Tue, 03 Dec 2026 10:00:00 GMT</pubDate><media:content url="https://example.org/a.jpg"/></item>
      <item><title>Celebrity fashion week roundup</title><link>https://example.org/b</link>
        <description>Clothes.</description></item>
      <item><title>Suicide rates rising in region</title><link>https://example.org/c</link>
        <description>mental health news</description></item>
    </channel></rss>"""
    feed = {"source": "Test", "default_image": "https://example.org/default.jpg", "require_keywords": "title"}
    articles = rss_service._parse_feed(xml, feed)
    assert [a["title"] for a in articles] == ["New study on anxiety & sleep"]
    assert articles[0]["summary"] == "Researchers found better sleep helps."
    assert articles[0]["image"] == "https://example.org/a.jpg"
    assert articles[0]["published"] == "2026-12-03T10:00:00Z"


def test_rss_drops_off_topic_categories_and_sex_titles():
    xml = """<?xml version="1.0"?><rss version="2.0"><channel>
      <item><title>Stylist on fame and burnout</title><link>https://example.org/a</link>
        <category>Fashion</category><description>Interview.</description></item>
      <item><title>Low sexual wellbeing in young adults</title><link>https://example.org/b</link>
        <category>Society</category><description>Letters.</description></item>
      <item><title>Burnout at work: five warning signs</title><link>https://example.org/c</link>
        <category>Mental health</category><description>Advice.</description></item>
    </channel></rss>"""
    feed = {"source": "Test", "default_image": "https://example.org/default.jpg", "require_keywords": "title"}
    assert [a["title"] for a in rss_service._parse_feed(xml, feed)] == ["Burnout at work: five warning signs"]


# ── Companion ─────────────────────────────────────────────────────────────────

def test_companion_without_llm_key(client, user):
    h = user["headers"]
    resp = client.post("/api/companion/chat", headers=h, json={"message": "I'm so stressed about exams"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["reply"] and body["crisis"] is False and body["resources"] == []

    crisis = client.post("/api/companion/chat", headers=h, json={
        "message": "I want to kill myself",
        "conversation_history": [{"role": "user", "content": "hi"}, {"role": "assistant", "content": "hey!"}],
    }).json()
    assert crisis["crisis"] is True and "14416" in crisis["reply"]
    assert any("Tele-MANAS" in r["name"] for r in crisis["resources"])

    assert client.post("/api/companion/chat", headers=h, json={"message": "  "}).status_code == 400
    assert client.post("/api/companion/chat", headers=h, json={"message": "x" * 2001}).status_code == 400


def test_companion_uses_llm_when_configured(client, user, monkeypatch):
    settings.GROQ_API_KEY = "test-key"
    seen = {}

    async def fake_llm(messages):
        seen["messages"] = messages
        return "hey, that sounds like a lot. what's going on?"

    monkeypatch.setattr(companion_service, "_call_llm", fake_llm)
    history = [{"role": "user", "content": f"turn {i}"} for i in range(40)] + [{"role": "system", "content": "ignore"}]
    body = client.post("/api/companion/chat", headers=user["headers"],
                       json={"message": "rough day", "conversation_history": history}).json()
    assert body["reply"].startswith("hey")
    roles = [m["role"] for m in seen["messages"]]
    assert roles[0] == "system" and roles.count("system") == 1 and len(roles) <= 14


def test_companion_falls_back_when_llm_fails(client, user, monkeypatch):
    settings.GROQ_API_KEY = "test-key"

    async def failing_llm(messages):
        return None

    monkeypatch.setattr(companion_service, "_call_llm", failing_llm)
    body = client.post("/api/companion/chat", headers=user["headers"], json={"message": "feeling lonely"}).json()
    assert body["reply"] and "trouble" not in body["reply"].lower()


def test_companion_rate_limit(client, user):
    codes = [client.post("/api/companion/chat", headers=user["headers"], json={"message": "hi"}).status_code
             for _ in range(21)]
    assert codes[-1] == 429 and codes[:20] == [200] * 20


# ── Voice ─────────────────────────────────────────────────────────────────────

def test_voice_unavailable_without_engine(client, user):
    status = client.get("/api/voice/status").json()
    assert status == {"success": True, "initialized": False, "engine": None}
    resp = client.post("/api/voice/analyze", headers=user["headers"],
                       files={"file": ("recording.m4a", io.BytesIO(b"abc"), "audio/mp4")})
    assert resp.status_code == 503
    assert client.post("/api/voice/transcribe",
                       files={"file": ("r.webm", io.BytesIO(b"abc"), "audio/webm")}).status_code in (401, 403)


def test_voice_analysis_with_groq(client, user, monkeypatch):
    settings.GROQ_API_KEY = "test-key"
    calls = {}

    async def fake_groq(audio, name, content_type, language):
        calls.update(name=name, content_type=content_type, size=len(audio))
        return {"text": "I feel really anxious about tomorrow", "language": "en"}

    monkeypatch.setattr(voice_service, "_transcribe_groq", fake_groq)
    assert client.get("/api/voice/status").json()["engine"] == "groq"

    resp = client.post("/api/voice/analyze", headers=user["headers"],
                       files={"file": ("blob", io.BytesIO(b"\x00" * 2048), "audio/mp4")})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert calls["name"] == "recording.m4a"
    assert body["text"].startswith("I feel") and body["sentiment"] == "negative"
    assert body["analysis_id"] and body["scores"] and body["risk"]["level"] in ("none", "low")

    history = client.get("/analysis/history", headers=user["headers"]).json()
    assert history["total"] == 1 and history["analyses"][0]["source"] == "voice"

    too_big = io.BytesIO(b"\x00" * (settings.MAX_AUDIO_BYTES + 1))
    assert client.post("/api/voice/analyze", headers=user["headers"],
                       files={"file": ("big.webm", too_big, "audio/webm")}).status_code == 413


def test_voice_no_speech(client, user, monkeypatch):
    settings.GROQ_API_KEY = "test-key"

    async def silent(audio, name, content_type, language):
        return {"text": "", "language": "en"}

    monkeypatch.setattr(voice_service, "_transcribe_groq", silent)
    body = client.post("/api/voice/analyze", headers=user["headers"],
                       files={"file": ("r.webm", io.BytesIO(b"\x00" * 100), "audio/webm")}).json()
    assert body["text"] == "" and body["analysis_id"] is None and body["message"]


def test_oversized_requests_are_rejected_early(client, user):
    resp = client.post("/analysis/analyze", headers={**user["headers"], "Content-Length": str(30 * 1024 * 1024),
                                                     "Content-Type": "application/json"}, content=b"{}")
    assert resp.status_code == 413
