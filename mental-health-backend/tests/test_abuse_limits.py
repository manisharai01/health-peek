"""
Limits that stop abuse without getting in real people's way: device tokens (a password guesser can't
lock the owner out), bounded limiter memory, IPv6 grouping, CORS, the database space guard,
per-account storage, the slim article list, and Groq's per-model quotas.
"""
import asyncio
import base64
import io
import json
import random

import httpx
import pytest
from PIL import Image

from app.core import rate_limit
from app.core.config import settings
from app.core.rate_limit import RateLimiter, _rate_key
from app.core.storage import storage_guard
from tests.conftest import auth_headers, register

PASSWORD = "secret123"


def _login(client, email="user@example.com", password=PASSWORD, ip="198.51.100.1", tokens=None):
    body = {"email": email, "password": password}
    if tokens is not None:
        body["device_tokens"] = tokens
    return client.post("/auth/login", json=body, headers={"CF-Connecting-IP": ip})


def _fail_from_many_addresses(client, email, times, tokens=None):
    return [_login(client, email=email, password=f"guess-{i}", ip=f"203.0.113.{i % 250}", tokens=tokens).status_code
            for i in range(times)]


# ── Sign-in: device tokens ────────────────────────────────────────────────────

def test_the_owner_can_still_sign_in_while_someone_guesses_their_password(client):
    device_token = register(client)["device_token"]
    assert device_token

    # Someone else fails 20 times from many addresses: new devices are locked out of the account...
    codes = _fail_from_many_addresses(client, "user@example.com", 21)
    assert codes[:20] == [401] * 20 and codes[20] == 429
    locked = _login(client, ip="198.51.100.50")
    assert locked.status_code == 429
    assert "phone or browser you've used before" in locked.json()["detail"]

    # ...but the owner's own browser or phone signs in as usual, and keeps its device token
    resp = _login(client, ip="198.51.100.51", tokens=[device_token])
    assert resp.status_code == 200, resp.text
    assert resp.json()["device_token"] == device_token


def test_a_device_that_keeps_failing_is_limited_on_its_own(client):
    device_token = register(client)["device_token"]
    codes = [_login(client, password=f"wrong-{i}", tokens=[device_token]).status_code for i in range(11)]
    assert codes[:10] == [401] * 10 and codes[10] == 429
    # Its failures didn't count against the account: other devices still sign in
    assert _login(client, ip="198.51.100.60").status_code == 200


def test_device_tokens_only_count_for_their_own_account(client):
    other_token = register(client, email="other@example.com")["device_token"]
    register(client)
    _fail_from_many_addresses(client, "user@example.com", 20)
    # A token from another account is no help with this one
    assert _login(client, tokens=[other_token]).status_code == 429
    # A device that hasn't signed in to an account before gets a new token for it
    fresh = _login(client, email="other@example.com", ip="198.51.100.70")
    assert fresh.status_code == 200
    assert fresh.json()["device_token"] and fresh.json()["device_token"] != other_token


@pytest.mark.parametrize("tokens", [
    ["not-a-token"],
    ["a" * 5000],
    [None, 5, {"x": 1}],
    "just-a-string",
    None,
    ["x"] * 50,
])
def test_odd_device_tokens_never_break_sign_in(client, tokens):
    register(client)
    resp = client.post("/auth/login", json={"email": "user@example.com", "password": PASSWORD, "device_tokens": tokens})
    assert resp.status_code == 200, resp.text


def test_device_tokens_and_sessions_cant_stand_in_for_each_other(client):
    data = register(client)
    # A device token isn't a session...
    assert client.get("/auth/me", headers=auth_headers(data["device_token"])).status_code == 401
    # ...and a session isn't a device token: guessing is still limited per account
    _fail_from_many_addresses(client, "user@example.com", 20)
    assert _login(client, tokens=[data["access_token"]]).status_code == 429


def test_a_forged_device_token_is_ignored(client):
    import jwt

    data = register(client)
    claims = jwt.decode(data["device_token"], options={"verify_signature": False})
    forged = jwt.encode(claims, "a-guessed-key-that-is-long-enough-1234", algorithm="HS256")
    _fail_from_many_addresses(client, "user@example.com", 20)
    assert _login(client, tokens=[forged]).status_code == 429


def test_wrong_passwords_when_deleting_the_account_dont_lock_sign_in(client, user):
    codes = [client.request("DELETE", "/auth/account", headers=user["headers"],
                            json={"password": f"wrong-{i}"}).status_code for i in range(6)]
    assert codes[:5] == [403] * 5 and codes[5] == 429
    assert _login(client).status_code == 200


def test_profile_changes_are_rate_limited(client, user):
    codes = [client.put("/auth/profile", headers=user["headers"], json={"full_name": f"Asha {i}"}).status_code
             for i in range(21)]
    assert codes[:20] == [200] * 20 and codes[20] == 429


def test_a_class_can_sign_up_together_on_one_network(client):
    codes = [client.post("/auth/register", json={"email": f"student{i}@example.com", "password": PASSWORD},
                         headers={"CF-Connecting-IP": "198.51.100.80"}).status_code for i in range(21)]
    assert codes[:20] == [200] * 20 and codes[20] == 429


# ── The limiter itself ────────────────────────────────────────────────────────

def test_limiter_memory_is_bounded():
    limiter = RateLimiter(3, 60, "slow down", max_keys=100)
    try:
        for i in range(1000):
            limiter.check(f"key-{i}")
        assert len(limiter._hits) <= 100
        # Checking a key doesn't store it
        limiter.ensure_allowed("never-recorded")
        assert "never-recorded" not in limiter._hits
        # The most recent keys are kept with their counts
        limiter.check("key-999")
        limiter.check("key-999")
        with pytest.raises(Exception) as err:
            limiter.check("key-999")
        assert err.value.status_code == 429 and int(err.value.headers["Retry-After"]) >= 1
    finally:
        rate_limit.ALL_LIMITERS.remove(limiter)


def test_requests_that_cost_more_than_the_limit_are_refused():
    limiter = RateLimiter(10, 60, "slow down")
    try:
        limiter.check("k", cost=7)
        with pytest.raises(Exception):
            limiter.check("k", cost=4)
        limiter.check("k", cost=3)
        with pytest.raises(Exception):
            limiter.check("other", cost=11)
        assert "other" not in limiter._hits
    finally:
        rate_limit.ALL_LIMITERS.remove(limiter)


def test_ipv6_addresses_are_limited_per_64():
    assert _rate_key("2001:db8:1:2:aaaa::1") == _rate_key("2001:db8:1:2:ffff:1:2:3") == "2001:db8:1:2::/64"
    assert _rate_key("2001:db8:1:3::1") != _rate_key("2001:db8:1:2::1")
    assert _rate_key("::ffff:198.51.100.7") == "198.51.100.7"
    assert _rate_key("198.51.100.7") == "198.51.100.7"
    assert len(_rate_key("x" * 5000)) == 64


def test_rotating_ipv6_addresses_doesnt_dodge_the_limit(client):
    codes = [client.post("/auth/login", json={"email": f"p{i}@example.com", "password": "Summer2026"},
                         headers={"CF-Connecting-IP": f"2001:db8:5:6::{i:x}"}).status_code for i in range(41)]
    assert codes[:40] == [401] * 40 and codes[40] == 429


# ── CORS ──────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("origin, allowed", [
    ("https://manisharai01.github.io", True),
    ("http://localhost:3000", True),
    ("http://127.0.0.1:5173", True),
    ("https://evil.example", False),
    ("https://manisharai01.github.io.evil.example", False),
])
def test_browsers_may_call_the_api_only_from_the_web_app(client, origin, allowed):
    resp = client.options("/auth/login", headers={
        "Origin": origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type"})
    assert (resp.headers.get("access-control-allow-origin") == origin) is allowed
    resp = client.get("/health", headers={"Origin": origin})
    assert (resp.headers.get("access-control-allow-origin") == origin) is allowed


def test_apps_without_an_origin_are_unaffected(client):
    register(client)
    assert _login(client).status_code == 200


# ── Database space and per-account storage ────────────────────────────────────

def _database_full(monkeypatch, fraction):
    async def used():
        return fraction
    monkeypatch.setattr(storage_guard, "used_fraction", used)


def test_nearly_full_database_pauses_big_uploads_but_keeps_the_app_working(client, user, monkeypatch):
    _database_full(monkeypatch, 0.9)
    resp = client.post("/analysis/import-chat/start", headers=user["headers"], json={})
    assert resp.status_code == 507 and "paused" in resp.json()["detail"]
    assert client.post("/analysis/analyze-bulk", headers=user["headers"], json={"messages": ["hi there"]}).status_code == 507
    # Small writes, reading and signing in still work
    assert client.post("/analysis/analyze", headers=user["headers"], json={"message": "I feel okay"}).status_code == 200
    assert client.get("/analysis/history", headers=user["headers"]).status_code == 200
    assert _login(client).status_code == 200

    _database_full(monkeypatch, 0.97)
    assert client.post("/analysis/analyze", headers=user["headers"], json={"message": "I feel okay"}).status_code == 507
    assert client.post("/auth/register", json={"email": "new@example.com", "password": PASSWORD}).status_code == 507
    assert _login(client).status_code == 200


def test_unknown_database_size_never_blocks_anyone(client, user):
    # mongomock has no dbStats: the guard must let everything through
    assert client.post("/analysis/import-chat/start", headers=user["headers"], json={}).status_code == 200


def test_one_account_cant_keep_unlimited_chats(client, user, monkeypatch):
    h = user["headers"]
    chat = "31/12/23, 10:30 pm - Asha Rao: hello there, feeling good today\n31/12/23, 10:31 pm - Ravi: great\n"
    monkeypatch.setattr(settings, "MAX_CHATS_PER_USER", 1)
    assert client.post("/analysis/import-chat", headers=h, json={"content": chat, "current_user_name": "Asha Rao"}).status_code == 200
    resp = client.post("/analysis/import-chat/start", headers=h, json={})
    assert resp.status_code == 409 and "delete some older" in resp.json()["detail"]


def test_imports_save_only_what_fits_in_the_accounts_history(client, user, monkeypatch):
    h = user["headers"]
    lines = "".join(f"31/12/23, 10:{i:02d} pm - Asha Rao: I am feeling really happy and grateful today {i}\n"
                    for i in range(30)) + "31/12/23, 10:45 pm - Ravi: so glad to hear it\n"
    monkeypatch.setattr(settings, "MAX_HISTORY_DOCS_PER_USER", 12)
    assert client.post("/analysis/analyze", headers=h, json={"message": "A calm and happy evening"}).status_code == 200
    resp = client.post("/analysis/import-chat", headers=h, json={"content": lines, "current_user_name": "Asha Rao"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["summary"]["saved_to_dashboard"] == 11   # 12 allowed, 1 already used
    # Full: the next import is refused with a way out
    resp = client.post("/analysis/import-chat/start", headers=h, json={})
    assert resp.status_code == 409 and "history is full" in resp.json()["detail"]


def test_bulk_analysis_counts_every_message(client, user):
    h = user["headers"]
    assert client.post("/analysis/analyze-bulk", headers=h, json={"messages": ["fine"] * 51}).status_code == 422
    assert client.post("/analysis/analyze-bulk", headers=h, json={"messages": ["feeling fine"] * 50}).status_code == 200
    resp = client.post("/analysis/analyze-bulk", headers=h, json={"messages": ["feeling fine"] * 11})
    assert resp.status_code == 429  # 60 a minute
    assert client.post("/analysis/analyze-bulk", headers=h, json={"messages": ["feeling fine"] * 10}).status_code == 200


# ── Articles: the list is small ───────────────────────────────────────────────

def _photo_data_uri(width=1600, height=1100):
    """A ~300 KB JPEG with photo-like detail (smooth random colours)."""
    rng = random.Random(7)
    image = Image.frombytes("RGB", (80, 55), rng.randbytes(80 * 55 * 3)).resize((width, height), Image.BICUBIC)
    out = io.BytesIO()
    image.save(out, "JPEG", quality=90)
    return out.getvalue()


def test_article_list_leaves_out_text_and_full_size_pictures(client, admin, user):
    photo = _photo_data_uri()
    section_image = "data:image/jpeg;base64," + base64.b64encode(photo[:200_000]).decode()
    resp = client.post("/blogs/admin-posts", headers=admin["headers"], data={
        "title": "Sleep", "description": "Rest well", "content": "Long text " * 500,
        "sections_json": json.dumps([{"heading": "Wind down", "body": "No screens", "image": section_image}]),
    }, files={"cover_image": ("cover.jpg", photo, "image/jpeg")})
    assert resp.status_code == 200, resp.text[:300]
    post_id = resp.json()["blog"]["id"]
    assert client.post(f"/blogs/admin-posts/{post_id}/like", headers=user["headers"]).status_code == 200

    listing = client.get("/blogs/admin-posts", headers=user["headers"])
    item = listing.json()["blogs"][0]
    assert "content" not in item and "sections" not in item
    assert item["cover_image"].startswith("data:image/jpeg;base64,") and len(item["cover_image"]) < 150_000
    assert item["liked"] is True and item["likes"] == 1
    assert len(listing.content) < 200_000
    assert client.get("/blogs/admin-posts").json()["blogs"][0]["liked"] is False

    # Opening the article gives everything
    full = client.get(f"/blogs/admin-posts/{post_id}").json()["blog"]
    assert full["content"].startswith("Long text") and full["sections"][0]["image"] == section_image
    assert len(full["cover_image"]) > len(photo)

    # Removing the cover removes the preview too
    resp = client.put(f"/blogs/admin-posts/{post_id}", headers=admin["headers"], data={
        "title": "Sleep", "description": "Rest well", "remove_cover": "true"})
    assert resp.status_code == 200
    assert client.get("/blogs/admin-posts").json()["blogs"][0]["cover_image"] is None


def test_posts_saved_before_previews_get_one(client):
    from app.routers.blogs import backfill_cover_previews
    from tests.conftest import _mock_client
    from app.utils.serialization import utcnow

    cover = "data:image/jpeg;base64," + base64.b64encode(_photo_data_uri()).decode()
    sync_db = _mock_client["health_peek_test"]._AsyncMongoMockDatabase__database
    sync_db.blog_posts.insert_one({"title": "Old", "description": "Before previews", "content": "x",
                                   "cover_image": cover, "likes": 0, "liked_by": [], "created_at": utcnow()})
    # Until the startup job runs, the list still shows the cover
    assert client.get("/blogs/admin-posts").json()["blogs"][0]["cover_image"] == cover
    client.portal.call(backfill_cover_previews)
    preview = client.get("/blogs/admin-posts").json()["blogs"][0]["cover_image"]
    assert preview.startswith("data:image/jpeg;base64,") and len(preview) < len(cover) // 5


def test_article_reads_are_limited_per_address(client):
    codes = [client.get("/blogs/admin-posts", headers={"CF-Connecting-IP": "198.51.100.90"}).status_code
             for _ in range(121)]
    assert codes[:120] == [200] * 120 and codes[120] == 429
    assert client.get("/blogs/admin-posts", headers={"CF-Connecting-IP": "198.51.100.91"}).status_code == 200


# ── Groq: each model has its own free quota ───────────────────────────────────

class _FakeGroq:
    """Stands in for httpx.AsyncClient.post: a 429 for the models in `exhausted`, else a reply."""

    def __init__(self, exhausted, reply):
        self.exhausted = set(exhausted)
        self.reply = reply
        self.models = []

    async def post(self, client_self, url, **kwargs):
        model = kwargs.get("json", {}).get("model") or kwargs.get("data", {}).get("model")
        self.models.append(model)
        if model in self.exhausted:
            return httpx.Response(429, headers={"retry-after": "30"}, json={"error": "rate limited"})
        return httpx.Response(200, json=self.reply)


def test_companion_switches_model_when_the_main_quota_is_used_up(client, user, monkeypatch):
    fake = _FakeGroq({settings.GROQ_CHAT_MODEL}, {"choices": [{"message": {"content": "Hey, I'm here."}}]})
    monkeypatch.setattr(httpx.AsyncClient, "post", lambda self, url, **kw: fake.post(self, url, **kw))
    monkeypatch.setattr(settings, "GROQ_API_KEY", "test-key")
    for _ in range(2):
        resp = client.post("/api/companion/chat", headers=user["headers"], json={"message": "I had a long day"})
        assert resp.status_code == 200 and resp.json()["reply"] == "Hey, I'm here."
    # The exhausted model was asked once, then skipped until its Retry-After passes
    assert fake.models == [settings.GROQ_CHAT_MODEL, settings.GROQ_CHAT_FALLBACK_MODEL, settings.GROQ_CHAT_FALLBACK_MODEL]


def test_companion_falls_back_to_its_own_replies_when_every_model_is_busy(client, user, monkeypatch):
    fake = _FakeGroq({settings.GROQ_CHAT_MODEL, settings.GROQ_CHAT_FALLBACK_MODEL}, {})
    monkeypatch.setattr(httpx.AsyncClient, "post", lambda self, url, **kw: fake.post(self, url, **kw))
    monkeypatch.setattr(settings, "GROQ_API_KEY", "test-key")
    resp = client.post("/api/companion/chat", headers=user["headers"], json={"message": "I had a long day"})
    assert resp.status_code == 200 and resp.json()["reply"]


def test_voice_switches_model_when_the_main_quota_is_used_up(monkeypatch):
    from app.services.voice_service import VoiceError, voice_service

    fake = _FakeGroq({settings.GROQ_WHISPER_MODEL}, {"text": "I feel calm", "language": "english", "segments": []})
    monkeypatch.setattr(httpx.AsyncClient, "post", lambda self, url, **kw: fake.post(self, url, **kw))
    monkeypatch.setattr(settings, "GROQ_API_KEY", "test-key")
    result = asyncio.run(voice_service.transcribe(b"RIFF....", "note.wav", "audio/wav"))
    assert result == {"text": "I feel calm", "language": "en"}
    assert fake.models == [settings.GROQ_WHISPER_MODEL, settings.GROQ_WHISPER_FALLBACK_MODEL]

    fake.exhausted.add(settings.GROQ_WHISPER_FALLBACK_MODEL)
    voice_service.cooldown.reset()
    with pytest.raises(VoiceError) as err:
        asyncio.run(voice_service.transcribe(b"RIFF....", "note.wav", "audio/wav"))
    assert err.value.status_code == 429
