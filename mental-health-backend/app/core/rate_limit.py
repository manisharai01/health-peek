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

    def check(self, key: str) -> None:
        now = time.monotonic()
        self._sweep(now)
        hits = self._hits[key]
        while hits and now - hits[0] > self.period:
            hits.popleft()
        if len(hits) >= self.max_calls:
            retry = max(1, int(self.period - (now - hits[0])))
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=self.message,
                headers={"Retry-After": str(retry)},
            )
        hits.append(now)

    def reset(self) -> None:
        self._hits.clear()


def client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


login_limiter = RateLimiter(10, 60, "Too many sign-in attempts. Please wait a minute and try again.")
register_limiter = RateLimiter(5, 600, "Too many accounts created from this network. Please try again later.")
companion_limiter = RateLimiter(20, 60, "You're sending messages very quickly — please wait a moment.")
voice_limiter = RateLimiter(10, 60, "Too many voice analyses in a short time — please wait a minute.")
analysis_limiter = RateLimiter(60, 60, "Too many analyses in a short time — please slow down a little.")
import_limiter = RateLimiter(10, 600, "Too many chat imports in a short time — please try again in a few minutes.")

ALL_LIMITERS = [login_limiter, register_limiter, companion_limiter, voice_limiter, analysis_limiter, import_limiter]
