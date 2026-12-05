"""JSON helpers: MongoDB stores naive UTC datetimes; clients need explicit UTC ('Z') timestamps."""

from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from bson import ObjectId


def as_utc(dt: datetime) -> datetime:
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def utc_iso(dt: Optional[datetime]) -> Optional[str]:
    if dt is None:
        return None
    return as_utc(dt).isoformat().replace("+00:00", "Z")


def json_safe(value: Any) -> Any:
    """Recursively convert datetimes to UTC ISO strings and ObjectIds to strings."""
    if isinstance(value, datetime):
        return utc_iso(value)
    if isinstance(value, ObjectId):
        return str(value)
    if isinstance(value, dict):
        return {k: json_safe(v) for k, v in value.items() if not (isinstance(k, str) and k.startswith("_analysis"))}
    if isinstance(value, (list, tuple)):
        return [json_safe(v) for v in value]
    return value


def utcnow() -> datetime:
    """Naive UTC 'now' (the representation stored in MongoDB)."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def local_day_bounds_utc(day: datetime, tz_offset_minutes: int):
    """
    UTC range covering a user-local calendar day.
    tz_offset_minutes follows JS getTimezoneOffset(): UTC = local + offset.
    """
    start_local = day.replace(hour=0, minute=0, second=0, microsecond=0)
    start_utc = start_local + timedelta(minutes=tz_offset_minutes)
    return start_utc, start_utc + timedelta(days=1)


def to_local(dt: datetime, tz_offset_minutes: int) -> datetime:
    """Naive UTC → naive user-local wall clock."""
    return dt - timedelta(minutes=tz_offset_minutes)
