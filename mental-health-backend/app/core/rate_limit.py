"""
Tiny in-memory sliding-window rate limiter (single instance deployments such as the Render
free tier). Protects login from brute force and the free Groq quota from abuse.
"""

import time
from collections import defaultdict, deque
from typing import Deque, Dict

from fastapi import HTTPException, Request, status


class RateLimiter:
    def __init__(self, max_calls: int, period_seconds: float, message: str):
        self.max_calls = max_calls
        self.period = period_seconds
        self.message = message
        self._hits: Dict[str, Deque[float]] = defaultdict(deque)
        self._last_sweep = time.monotonic()

    def _sweep(self, now: float) -> None:
        if now - self._last_sweep < 300 and len(self._hits) < 10000:
            return
        for key in [k for k, q in self._hits.items() if not q or now - q[-1] > self.period]:
            self._hits.pop(key, None)
        self._last_sweep = now

    def _recent(self, key: str, now: float) -> Deque[float]:
        self._sweep(now)
        hits = self._hits[key]
        while hits and now - hits[0] > self.period:
            hits.popleft()
        return hits

    def ensure_allowed(self, key: str) -> None:
        """Raise 429 if `key` is over the limit, without counting this call (see record)."""
        now = time.monotonic()
        hits = self._recent(key, now)
        if len(hits) >= self.max_calls:
            retry = max(1, int(self.period - (now - hits[0])))
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=self.message,
                headers={"Retry-After": str(retry)},
            )

    def record(self, key: str) -> None:
        now = time.monotonic()
        self._recent(key, now).append(now)

    def check(self, key: str) -> None:
        """Count this call for `key`; 429 once it is over the limit."""
        self.ensure_allowed(key)
        self.record(key)

    def reset(self) -> None:
        self._hits.clear()


def client_ip(request: Request) -> str:
    """
    The caller's IP for rate limits. Render serves apps through Cloudflare, which sets
    CF-Connecting-IP / True-Client-IP itself (a value sent by the client is replaced). Anything a
    client puts at the front of X-Forwarded-For is kept by the proxies, so that is only a fallback.
    """
    for header in ("cf-connecting-ip", "true-client-ip"):
        value = (request.headers.get(header) or "").strip()
        if value:
            return value
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


GLOBAL = "all"   # key for limits shared by every caller

# Sign-in: per address + account, per address, and failed attempts per account from anywhere
login_limiter = RateLimiter(10, 60, "Too many sign-in attempts. Please wait a minute and try again.")
login_ip_limiter = RateLimiter(30, 60, "Too many sign-in attempts from this network. Please wait a minute and try again.")
login_failure_limiter = RateLimiter(
    20, 900, "Too many failed sign-in attempts for this account. Please wait 15 minutes and try again.")
register_limiter = RateLimiter(5, 600, "Too many accounts created from this network. Please try again later.")
register_global_limiter = RateLimiter(300, 3600, "Sign-ups are busy right now. Please try again in a little while.")

# Groq's free quota is shared by everyone: per-minute and per-day caps per user
companion_limiter = RateLimiter(20, 60, "You're sending messages very quickly — please wait a moment.")
companion_daily_limiter = RateLimiter(
    300, 86400, "You've reached today's limit for companion messages. Please come back tomorrow.")
voice_limiter = RateLimiter(10, 60, "Too many voice analyses in a short time — please wait a minute.")
voice_daily_limiter = RateLimiter(
    30, 86400, "You've reached today's limit for voice analyses. You can still type how you feel.")

analysis_limiter = RateLimiter(60, 60, "Too many analyses in a short time — please slow down a little.")
import_limiter = RateLimiter(10, 600, "Too many chat imports in a short time — please try again in a few minutes.")
chat_preview_limiter = RateLimiter(30, 600, "Too many chat previews in a short time — please wait a few minutes.")
chat_part_limiter = RateLimiter(150, 600, "Uploading too quickly — please wait a few minutes and try again.")

# Heavy reads (thousands of analyses each) and PDF reports
dashboard_limiter = RateLimiter(60, 60, "Too many requests in a short time — please slow down a little.")
report_limiter = RateLimiter(10, 600, "Too many reports in a short time — please wait a few minutes.")

ALL_LIMITERS = [
    login_limiter, login_ip_limiter, login_failure_limiter, register_limiter, register_global_limiter,
    companion_limiter, companion_daily_limiter, voice_limiter, voice_daily_limiter,
    analysis_limiter, import_limiter, chat_preview_limiter, chat_part_limiter,
    dashboard_limiter, report_limiter,
]
