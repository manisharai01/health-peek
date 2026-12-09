"""
Abuse protections: request size limits (also for chunked bodies), per-account sign-in limits,
caps on chat uploads, security headers, unique emails and regex patterns that stay linear.
"""
import json
import time

import pytest

from app.core.config import settings
from app.services.chat_parser import ChatParser
from app.services.sentiment_service import EMOJI_CACHE_MAX_CHARS, sentiment_service
from tests.conftest import auth_headers, register

MB = 1024 * 1024


def _chunked(data: bytes, size: int = 64 * 1024):
    """A request body without Content-Length (sent with Transfer-Encoding: chunked)."""
    for i in range(0, len(data), size):
        yield data[i:i + size]


def test_security_headers(client):
    resp = client.get("/health")
    assert resp.headers["x-content-type-options"] == "nosniff"
    assert resp.headers["x-frame-options"] == "DENY"
    assert resp.headers["referrer-policy"] == "no-referrer"
    assert "max-age" in resp.headers["strict-transport-security"]


def test_large_bodies_are_cut_off_even_without_content_length(client, user):
    body = json.dumps({"email": "a@example.com", "password": "x" * (2 * MB)}).encode()
    # Declared size over the 1 MB default
    assert client.post("/auth/login", content=body, headers={"Content-Type": "application/json"}).status_code == 413
    # Same body streamed in chunks (no Content-Length): counted as it arrives
    resp = client.post("/auth/login", content=_chunked(body), headers={"Content-Type": "application/json"})
    assert resp.status_code == 413
    resp = client.post("/analysis/analyze", content=_chunked(b'{"message": "' + b"a" * (2 * MB) + b'"}'),
                       headers={**user["headers"], "Content-Type": "application/json"})
    assert resp.status_code == 413


def test_upload_routes_keep_their_larger_limits(client, user):
    # A chat part of the maximum size is accepted (it is far over the 1 MB default)
    start = client.post("/analysis/import-chat/start", headers=user["headers"], json={}).json()
    line = "31/12/23, 10:30 pm - Asha Rao: नमस्ते, आज का दिन अच्छा था 😊\n"
    content = (line * (settings.MAX_CHAT_CHUNK_CHARS // len(line)))[:settings.MAX_CHAT_CHUNK_CHARS]
    resp = client.post(f"/analysis/import-chat/{start['import_id']}/chunk", headers=user["headers"],
                       json={"index": 0, "content": content})
    assert resp.status_code == 200, resp.text[:200]
    assert resp.json()["messages"] > 10000


def test_blog_post_sections_over_one_megabyte(client, admin):
    """Section images travel inside the sections field: more than Starlette's default 1 MB part size."""
    image = "data:image/png;base64," + "A" * (2 * MB)
    sections = [{"heading": "Breathe", "body": "Slow breaths help.", "image": image}]
    resp = client.post("/blogs/admin-posts", headers=admin["headers"], data={
        "title": "Calm", "description": "Breathing exercises", "sections_json": json.dumps(sections),
    })
    assert resp.status_code == 200, resp.text[:300]
    assert resp.json()["blog"]["sections"][0]["image"] == image


def test_failed_sign_ins_are_limited_per_account_from_any_address(client):
    register(client)
    register(client, email="other@example.com")
    codes = []
    for i in range(21):
        # A different address every time, as an attacker rotating IPs would
        resp = client.post("/auth/login", json={"email": "user@example.com", "password": f"guess-{i}"},
                           headers={"CF-Connecting-IP": f"203.0.113.{i}"})
        codes.append(resp.status_code)
    assert codes[:20] == [401] * 20 and codes[20] == 429
    # Now even the right password waits until the window passes
    resp = client.post("/auth/login", json={"email": "USER@example.com", "password": "secret123"},
                       headers={"CF-Connecting-IP": "198.51.100.1"})
    assert resp.status_code == 429
    # Other accounts are unaffected
    resp = client.post("/auth/login", json={"email": "other@example.com", "password": "secret123"},
                       headers={"CF-Connecting-IP": "198.51.100.1"})
    assert resp.status_code == 200


def test_rate_limits_use_the_address_set_by_the_proxy(client):
    register(client)
    login = {"email": "user@example.com", "password": "secret123"}
    # A forged X-Forwarded-For doesn't give fresh limits when the proxy's own header is present
    codes = [client.post("/auth/login", json=login, headers={
        "CF-Connecting-IP": "198.51.100.7", "X-Forwarded-For": f"10.0.0.{i}"}).status_code for i in range(11)]
    assert codes[:10] == [200] * 10 and codes[10] == 429


def test_password_spraying_from_one_address_is_limited(client):
    """One password tried on many accounts from one address: 40 failures per 15 minutes."""
    codes = [client.post("/auth/login", json={"email": f"person{i}@example.com", "password": "Summer2026"},
                         headers={"CF-Connecting-IP": "198.51.100.9"}).status_code for i in range(41)]
    assert codes[:40] == [401] * 40 and codes[40] == 429
    assert "from this network" in client.post("/auth/login", json={
        "email": "someone@example.com", "password": "x"}, headers={"CF-Connecting-IP": "198.51.100.9"}).json()["detail"]


def test_register_checks_the_profile_image(client):
    base = {"email": "pic@example.com", "password": "secret123", "full_name": "Pic Person"}
    resp = client.post("/auth/register", json={**base, "profile_image": "https://example.com/me.png"})
    assert resp.status_code == 400
    resp = client.post("/auth/register", json={
        **base, "profile_image": "data:image/png;base64," + "A" * settings.MAX_PROFILE_IMAGE_CHARS})
    assert resp.status_code == 413
    ok = client.post("/auth/register", json={**base, "profile_image": "data:image/png;base64,iVBORw0KGgo="})
    assert ok.status_code == 200


def test_one_account_per_email_even_when_the_check_is_skipped(client):
    from app.services.user_service import user_service

    register(client, email="dup@example.com")
    original = user_service.find_by_email

    async def miss(email):  # as if two sign-ups checked at the same moment
        return None

    user_service.find_by_email = miss
    try:
        resp = client.post("/auth/register", json={"email": "dup@example.com", "password": "secret123"})
    finally:
        user_service.find_by_email = original
    assert resp.status_code == 400
    assert "already exists" in resp.json()["detail"]


def test_chat_upload_caps(client, user, monkeypatch):
    h = user["headers"]
    start = client.post("/analysis/import-chat/start", headers=h, json={"format_type": "x" * 41})
    assert start.status_code == 422  # format/language names are short

    import_id = client.post("/analysis/import-chat/start", headers=h, json={}).json()["import_id"]
    part = "31/12/23, 10:30 pm - Asha Rao: hello there, how are you\n" * 20
    assert client.post(f"/analysis/import-chat/{import_id}/chunk", headers=h,
                       json={"index": settings.MAX_CHAT_PARTS, "content": part}).status_code == 413
    monkeypatch.setattr(settings, "MAX_CHAT_TOTAL_CHARS", len(part) * 2)
    for index in (0, 1):
        assert client.post(f"/analysis/import-chat/{import_id}/chunk", headers=h,
                           json={"index": index, "content": part}).status_code == 200
    resp = client.post(f"/analysis/import-chat/{import_id}/chunk", headers=h, json={"index": 2, "content": part})
    assert resp.status_code == 413
    assert "too long" in resp.json()["detail"]


def test_starting_uploads_drops_the_oldest_unfinished_one(client, user):
    from tests.conftest import _mock_client

    h = user["headers"]
    part = "31/12/23, 10:30 pm - Asha Rao: hello there\n"
    ids = []
    for _ in range(3):
        import_id = client.post("/analysis/import-chat/start", headers=h, json={}).json()["import_id"]
        assert client.post(f"/analysis/import-chat/{import_id}/chunk", headers=h,
                           json={"index": 0, "content": part}).status_code == 200
        ids.append(import_id)
        time.sleep(0.01)
    sync_db = _mock_client["health_peek_test"]._AsyncMongoMockDatabase__database
    remaining = {str(d["_id"]) for d in sync_db.chat_imports.find({"status": "uploading"})}
    assert remaining == set(ids[1:])
    assert sync_db.chat_import_messages.count_documents({"import_id": ids[0]}) == 0
    # The dropped upload can't be finished any more
    assert client.post(f"/analysis/import-chat/{ids[0]}/finish", headers=h).status_code == 404


def test_chat_preview_is_rate_limited(client, user):
    body = {"content": "31/12/23, 10:30 pm - Asha Rao: hello there\n31/12/23, 10:31 pm - Ravi: hi\n"}
    codes = [client.post("/analysis/import-chat/preview", headers=user["headers"], json=body).status_code
             for _ in range(31)]
    assert codes[:30] == [200] * 30 and codes[30] == 429


def test_reports_are_rate_limited(client, user):
    codes = [client.get("/dashboard/reports/charts", headers=user["headers"]).status_code for _ in range(11)]
    assert 429 not in codes[:10] and codes[10] == 429


@pytest.mark.parametrize("text", [
    "2023-12-31 22:30" + " " * 200_000 + "x",          # timestamp, then spaces that never reach "name:"
    "A: x" + " " * 200_000 + "y",                      # "<this message was edited>" check on a long gap
    "A:" + " " * 200_000,
    "31/12/23, 10:30 pm - A: hi" + "\n" * 200_000 + "z",  # one message with 200k blank lines
    "[31.12.2023 22:30]" + " " * 200_000 + "x",
    "Name, " * 50_000,
])
def test_parser_stays_fast_on_hostile_input(text):
    started = time.perf_counter()
    for fmt in (None, "whatsapp", "telegram", "discord", "generic"):
        ChatParser.parse_with_meta(text, fmt)
    assert time.perf_counter() - started < 5


def test_parser_still_reads_generic_and_edited_messages():
    messages, has_timestamps = ChatParser.parse_generic(
        "2023-12-31 22:30 - Asha: first line\ncontinued\n"
        "2023-12-31 22:31 Ravi: fixed it <This message was edited>\n"
        "[2023-12-31 22:32]Meera:   spaced out\n"
    )
    assert has_timestamps
    assert [(m["sender"], m["message"]) for m in messages] == [
        ("Asha", "first line\ncontinued"), ("Ravi", "fixed it"), ("Meera", "spaced out")]
    # WhatsApp: blank lines inside a message are kept, the edited marker is dropped
    whatsapp = ChatParser.parse_with_meta(
        "31/12/23, 10:30 pm - Asha: \n\nfirst\n\nsecond   <This message was edited>\n31/12/23, 10:31 pm - Ravi: ok\n")
    assert [(m["sender"], m["message"]) for m in whatsapp["messages"]] == [("Asha", "first\n\nsecond"), ("Ravi", "ok")]


def test_emoji_sentiment_caches_only_short_texts():
    sentiment_service._cached_emoji_sentiment.cache_clear()
    assert sentiment_service.analyze_emoji_sentiment("so happy 😊") == ("positive", 1.0)
    assert sentiment_service.analyze_emoji_sentiment("😢" * (EMOJI_CACHE_MAX_CHARS + 1)) == ("negative", 1.0)
    assert sentiment_service._cached_emoji_sentiment.cache_info().currsize == 1


def test_admin_post_list_and_detail_survive_a_missing_token(client):
    assert client.get("/blogs/admin-posts", headers=auth_headers("bad")).status_code == 200


def test_delete_account_removes_everything_and_ends_sessions(client, user, admin):
    from tests.conftest import _mock_client

    h = user["headers"]
    assert client.post("/analysis/analyze", headers=h, json={"message": "I feel calm today"}).status_code == 200
    chat = "31/12/23, 10:30 pm - Asha Rao: hello there, feeling good\n31/12/23, 10:31 pm - Ravi: great to hear\n"
    assert client.post("/analysis/import-chat", headers=h, json={"content": chat, "current_user_name": "Asha Rao"}).status_code == 200
    unfinished = client.post("/analysis/import-chat/start", headers=h, json={}).json()["import_id"]
    assert client.post(f"/analysis/import-chat/{unfinished}/chunk", headers=h, json={"index": 0, "content": chat}).status_code == 200
    post = client.post("/blogs/admin-posts", headers=admin["headers"], data={"title": "Rest", "description": "Sleep tips"}).json()["blog"]
    assert client.post(f"/blogs/admin-posts/{post['id']}/like", headers=h).json()["likes"] == 1

    # The password is required, and a wrong one changes nothing
    assert client.request("DELETE", "/auth/account", headers=h, json={"password": "wrong-one"}).status_code == 403
    assert client.get("/auth/me", headers=h).status_code == 200
    resp = client.request("DELETE", "/auth/account", headers=h, json={"password": "secret123"})
    assert resp.status_code == 200, resp.text

    sync_db = _mock_client["health_peek_test"]._AsyncMongoMockDatabase__database
    uid = user["user"]["id"]
    for name in ("analysis_history", "chat_analyses", "chat_imports"):
        assert sync_db[name].count_documents({"user_id": uid}) == 0, name
    assert sync_db.chat_import_messages.count_documents({"import_id": unfinished}) == 0
    assert sync_db.users.count_documents({"email": "user@example.com"}) == 0
    liked = client.get(f"/blogs/admin-posts/{post['id']}").json()["blog"]
    assert liked["likes"] == 0
    # The old token stops working everywhere, and the email can sign up again
    assert client.get("/analysis/history", headers=h).status_code == 401
    assert client.post("/auth/login", json={"email": "user@example.com", "password": "secret123"}).status_code == 401
    register(client)
