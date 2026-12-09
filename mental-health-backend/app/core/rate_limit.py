"""
In-memory sliding-window rate limits (one instance, as on the Render free tier).

How a limit is keyed decides whom an attacker can hurt, so:
* signed-in features are limited per account (the user id in the token can't be faked);
* sign-in is limited per device that has signed in to the account before (device tokens, see
  core/security.py), and otherwise per account and per network address. Someone guessing a
  password, or failing on purpose to lock the owner out, can only block devices the account has
  never used, never the owner's own phone or browser;
* anonymous endpoints are limited per network address, with generous numbers, because many
  people can share one address (mobile carriers, colleges, offices);
* a few global caps protect what everyone shares (sign-ups, the free Groq quota).

Every limit answers 429 with a message the apps show as-is, plus a Retry-After header.
Memory is bounded: each limiter keeps at most `max_keys` keys, dropping the least recently used.
"""

import ipaddress
import logging
import math
import time
from collections import OrderedDict
from typing import List

from fastapi import HTTPException, Request, status

logger = logging.getLogger(__name__)

ALL_LIMITERS: List["RateLimiter"] = []


class RateLimiter:
    def __init__(self, max_calls: int, period_seconds: float, message: str, max_keys: int = 50_000):
        self.max_calls = max_calls
        self.period = period_seconds
        self.message = message
        self.max_keys = max_keys
        # key -> times of its recent calls (oldest first); keys in least-recently-used order
        self._hits: "OrderedDict[str, List[float]]" = OrderedDict()
        self._last_sweep = time.monotonic()
        ALL_LIMITERS.append(self)

    def _sweep(self, now: float, force: bool = False) -> None:
        """Forget keys with no call inside the window."""
        if not force and now - self._last_sweep < 60:
            return
        self._last_sweep = now
        cutoff = now - self.period
        for key in [k for k, hits in self._hits.items() if not hits or hits[-1] <= cutoff]:
            del self._hits[key]

    def _recent(self, key: str, now: float) -> List[float]:
        """This key's calls inside the window (never adds the key)."""
        hits = self._hits.get(key)
        if not hits:
            return []
        cutoff = now - self.period
        if hits[0] <= cutoff:
            hits[:] = [t for t in hits if t > cutoff]
        return hits

    def ensure_allowed(self, key: str, cost: int = 1) -> None:
        """Raise 429 if `cost` more calls for `key` would go over the limit, without counting them."""
        now = time.monotonic()
        self._sweep(now)
        hits = self._recent(key, now)
        if len(hits) + cost > self.max_calls:
            retry = self.period - (now - hits[0]) if hits and cost <= self.max_calls else self.period
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=self.message,
                headers={"Retry-After": str(max(1, math.ceil(retry)))},
            )

    def record(self, key: str, cost: int = 1) -> None:
        now = time.monotonic()
        hits = self._hits.get(key)
        if hits is None:
            if len(self._hits) >= self.max_keys:
                self._sweep(now, force=True)
                while len(self._hits) >= self.max_keys:
                    self._hits.popitem(last=False)
            hits = self._hits[key] = []
        else:
            self._hits.move_to_end(key)
        hits.extend([now] * cost)
        if len(hits) > self.max_calls:  # only the newest max_calls can matter
            del hits[:len(hits) - self.max_calls]

    def check(self, key: str, cost: int = 1) -> None:
        """Count `cost` calls for `key`; 429 (counting nothing) once that would go over the limit."""
        self.ensure_allowed(key, cost)
        self.record(key, cost)

    def reset(self) -> None:
        self._hits.clear()


_ip_source_logged = False


def _rate_key(address: str) -> str:
    """
    One key per connection: IPv6 addresses are grouped by their /64 prefix, because a single home
    or server gets a whole /64 and could otherwise change address for every request.
    """
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return address[:64]
    if ip.version == 6:
        if ip.ipv4_mapped:
            return str(ip.ipv4_mapped)
        return str(ipaddress.ip_network(f"{ip}/64", strict=False))
    return str(ip)


def _log_ip_source(request: Request, source: str) -> None:
    """Once per process: which header per-address limits use on this host (no addresses are logged)."""
    global _ip_source_logged
    if _ip_source_logged:
        return
    _ip_source_logged = True
    forwarded = [p.strip() for p in (request.headers.get("x-forwarded-for") or "").split(",") if p.strip()]
    cf = (request.headers.get("cf-connecting-ip") or "").strip()
    if source == "x-forwarded-for":
        logger.warning("Per-address rate limits use the first X-Forwarded-For address (%d entries, no "
                       "CF-Connecting-IP): clients can choose that address, so per-address limits can be "
                       "dodged on this host. Per-account limits still apply.", len(forwarded))
    else:
        logger.info("Per-address rate limits use %s (X-Forwarded-For has %d entries; CF-Connecting-IP is %s)",
                    source, len(forwarded),
                    "the second-to-last of them, as expected behind Cloudflare"
                    if len(forwarded) >= 2 and cf == forwarded[-2] else ("present" if cf else "absent"))


def client_ip(request: Request) -> str:
    """
    The caller's network address, as a rate-limit key. Render serves apps through Cloudflare, which
    sets CF-Connecting-IP / True-Client-IP itself (a value sent by the client is replaced). Anything
    a client puts at the front of X-Forwarded-For is kept by the proxies, so that is only a fallback.
    """
    for header in ("cf-connecting-ip", "true-client-ip"):
        value = (request.headers.get(header) or "").strip()
        if value:
            _log_ip_source(request, header)
            return _rate_key(value)
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        _log_ip_source(request, "x-forwarded-for")
        return _rate_key(forwarded.split(",")[0].strip())
    return _rate_key(request.client.host) if request.client else "unknown"


GLOBAL = "all"   # key for limits shared by every caller

# ── Sign-in ───────────────────────────────────────────────────────────────────
# Every attempt, per address + account and per address (generous: many people can share an address)
login_limiter = RateLimiter(10, 60, "Too many sign-in attempts. Please wait a minute and try again.")
login_ip_limiter = RateLimiter(60, 60, "Too many sign-in attempts from this network. Please wait a minute and try again.")
# Wrong passwords from a device that has signed in to the account before count only against that device;
# from anywhere else they count against the account and the address (one password tried on many accounts)
device_failure_limiter = RateLimiter(10, 900, "Too many failed sign-in attempts. Please wait 15 minutes and try again.")
login_failure_limiter = RateLimiter(
    20, 900, "Too many failed sign-in attempts for this account. Please wait 15 minutes, "
             "or sign in on a phone or browser you've used before.")
login_ip_failure_limiter = RateLimiter(
    40, 900, "Too many failed sign-in attempts from this network. Please wait 15 minutes and try again.")
# Confirming a sensitive action (deleting the account) with the password: per account
password_check_limiter = RateLimiter(5, 900, "Too many wrong passwords. Please wait 15 minutes and try again.")

# ── Sign-up ───────────────────────────────────────────────────────────────────
# A class or family can sign up together on one network; one address can't make thousands of accounts
register_limiter = RateLimiter(20, 3600, "Too many accounts created from this network. Please try again later.")
register_global_limiter = RateLimiter(300, 3600, "Sign-ups are busy right now. Please try again in a little while.")

# ── Signed-in features (per account) ─────────────────────────────────────────
# Groq's free quota is shared by everyone: per-minute and per-day caps per user
companion_limiter = RateLimiter(20, 60, "You're sending messages very quickly — please wait a moment.")
companion_daily_limiter = RateLimiter(
    300, 86400, "You've reached today's limit for companion messages. Please come back tomorrow.")
voice_limiter = RateLimiter(10, 60, "Too many voice analyses in a short time — please wait a minute.")
voice_daily_limiter = RateLimiter(
    30, 86400, "You've reached today's limit for voice analyses. You can still type how you feel.")

# Each message of a bulk request counts
analysis_limiter = RateLimiter(60, 60, "Too many analyses in a short time — please slow down a little.")
analysis_daily_limiter = RateLimiter(
    1000, 86400, "You've reached today's limit for analyses. Please come back tomorrow.")
import_limiter = RateLimiter(10, 600, "Too many chat imports in a short time — please try again in a few minutes.")
chat_preview_limiter = RateLimiter(30, 600, "Too many chat previews in a short time — please wait a few minutes.")
chat_part_limiter = RateLimiter(150, 600, "Uploading too quickly — please wait a few minutes and try again.")
profile_limiter = RateLimiter(20, 600, "Too many profile changes in a short time — please wait a few minutes.")

# Heavy reads (thousands of analyses each) and PDF reports
dashboard_limiter = RateLimiter(60, 60, "Too many requests in a short time — please slow down a little.")
report_limiter = RateLimiter(10, 600, "Too many reports in a short time — please wait a few minutes.")

# ── Anonymous reads (per address) ─────────────────────────────────────────────
public_read_limiter = RateLimiter(120, 60, "Too many requests from this network. Please wait a minute and try again.")
