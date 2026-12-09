"""
Test fixtures: the whole API runs against an in-memory MongoDB (mongomock-motor), so tests
never touch a real database, and external services (Groq, RSS feeds) are never called.
"""
import os
import sys

# Must be set before the app is imported
os.environ.update({
    "DISABLE_AI_MODELS": "true",
    "DISABLE_VOICE": "true",
    "DISABLE_RSS_WARMUP": "true",
    "GROQ_API_KEY": "",
    "ADMIN_EMAILS": "admin@example.com",
    "JWT_SECRET": "test-secret-for-pytest-only-0123456789abcdef",
    "DATABASE_URL": "mongodb://unused-in-tests:27017",
})
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

import main  # noqa: E402
from app.core import database as db_module  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.core.rate_limit import ALL_LIMITERS  # noqa: E402

_mock_client = AsyncMongoMockClient()


async def _fake_connect():
    db_module.database.client = _mock_client
    db_module.database.database = _mock_client["health_peek_test"]
    await db_module.ensure_indexes()


async def _fake_close():
    pass


main.connect_to_mongo = _fake_connect
main.close_mongo_connection = _fake_close


@pytest.fixture(scope="session")
def client():
    with TestClient(main.app) as test_client:
        yield test_client


@pytest.fixture(autouse=True)
def clean_state(client):
    """Empty database, fresh rate limits, Groq quotas and storage checks, and no Groq key before every test."""
    from app.core.storage import storage_guard
    from app.services.companion_service import companion_service
    from app.services.voice_service import voice_service

    _clear_all(_mock_client["health_peek_test"])
    for limiter in ALL_LIMITERS:
        limiter.reset()
    storage_guard.reset()
    companion_service.cooldown.reset()
    voice_service.cooldown.reset()
    original_key = settings.GROQ_API_KEY
    settings.GROQ_API_KEY = ""
    yield
    settings.GROQ_API_KEY = original_key


def _clear_all(database):
    """Delete every document (collections are kept so cached collection objects stay valid)."""
    sync_db = database._AsyncMongoMockDatabase__database  # the synchronous mongomock database
    for name in sync_db.list_collection_names():
        sync_db[name].delete_many({})


def register(client, email="user@example.com", password="secret123", full_name="Asha Rao"):
    resp = client.post("/auth/register", json={"email": email, "password": password, "full_name": full_name})
    assert resp.status_code == 200, resp.text
    return resp.json()


def auth_headers(token):
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def user(client):
    data = register(client)
    return {"token": data["access_token"], "headers": auth_headers(data["access_token"]), "user": data["user"]}


@pytest.fixture
def admin(client):
    data = register(client, email="admin@example.com", full_name="Site Admin")
    return {"token": data["access_token"], "headers": auth_headers(data["access_token"]), "user": data["user"]}
