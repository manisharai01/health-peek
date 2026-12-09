"""
Database space guard. On the free MongoDB tier (Atlas M0, 512 MB) a full database makes every
write fail and the whole app stops working. As the database gets close to its limit, requests that
add a lot of data (chat imports, bulk analyses) are refused first, then small writes, so signing in,
reading and deleting keep working and people can free space.
"""
import logging
import time
from typing import Optional

from fastapi import HTTPException

from .config import settings
from .database import get_database

logger = logging.getLogger(__name__)

CHECK_EVERY_SECONDS = 60
LARGE_WRITE_LIMIT = 0.85     # share of the limit above which big uploads are refused
SMALL_WRITE_LIMIT = 0.95     # ... and any new data


class StorageGuard:
    def __init__(self):
        self._used_bytes: Optional[float] = None
        self._checked_at = float("-inf")
        self._unavailable_logged = False

    @property
    def limit_bytes(self) -> int:
        return settings.DB_STORAGE_LIMIT_MB * 1024 * 1024

    async def used_fraction(self) -> Optional[float]:
        """How full the database is (0-1), or None when unknown or unlimited."""
        if self.limit_bytes <= 0:
            return None
        now = time.monotonic()
        if now - self._checked_at >= CHECK_EVERY_SECONDS:
            self._checked_at = now
            try:
                stats = await get_database().command("dbStats")
                self._used_bytes = float(stats.get("dataSize") or 0) + float(stats.get("indexSize") or 0)
            except Exception as e:
                if not self._unavailable_logged:
                    logger.warning(f"Database size unavailable ({e}); storage limits are not enforced")
                    self._unavailable_logged = True
                self._used_bytes = None
        return None if self._used_bytes is None else self._used_bytes / self.limit_bytes

    def note_write(self, approx_bytes: float) -> None:
        """Count data just written, so a burst of uploads is noticed before the next size check."""
        if self._used_bytes is not None:
            self._used_bytes += approx_bytes

    async def ensure_room(self, large: bool) -> None:
        """507 when the database is too full for this kind of write."""
        fraction = await self.used_fraction()
        if fraction is None or fraction < (LARGE_WRITE_LIMIT if large else SMALL_WRITE_LIMIT):
            return
        logger.error("Database is %.0f%% full (limit %d MB): refusing a %s write. Free space or raise "
                     "DB_STORAGE_LIMIT_MB.", fraction * 100, settings.DB_STORAGE_LIMIT_MB, "large" if large else "small")
        raise HTTPException(
            status_code=507,
            detail=("Storage is nearly full right now, so new uploads are paused. Please try again later."
                    if large else "Storage is full right now. Please try again later."),
        )

    def reset(self) -> None:
        self._used_bytes = None
        self._checked_at = float("-inf")


storage_guard = StorageGuard()
