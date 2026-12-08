"""
Chat Import Parser Service

Formats
───────
* WhatsApp  – Android ("31/12/23, 10:30 pm - Name: text") and iOS ("[31/12/23, 10:30:45 PM] Name: text")
              exports in any locale: DD/MM or MM/DD (auto-detected), 2/4-digit years, '/', '.' or '-'
              separators, 12h (AM/PM, am/pm, a.m.) or 24h clocks, invisible direction marks,
              narrow no-break spaces, multi-line messages, media / deleted placeholders and
              system notices.
* Telegram  – Telegram Desktop JSON export (result.json) and copied text
              ("Name, [31.12.2023 22:30]" followed by the message lines).
* Discord   – DiscordChatExporter plain-text ("[12/31/2023 10:30 PM] name" + message lines).
* Generic   – "[2023-12-31 22:30] Name: text", "2023-12-31 22:30 Name: text" or plain "Name: text"
              (timestamps are synthesised when the export has none; has_timestamps=False).

Each message: {timestamp, sender, message, platform, kind: text|media|deleted}
"""

from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timedelta
from typing import Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

_INVISIBLE = "‎‏‪‫‬‭‮﻿⁦⁧⁨⁩"
_INVISIBLE_RE = re.compile(f"[{_INVISIBLE}]")
_SPACES_RE = re.compile(r"[    ]")

_DATE = r"\d{1,4}[./\-]\d{1,2}[./\-]\d{1,4}"
_TIME = r"\d{1,2}[:.]\d{2}(?:[:.]\d{2})?"
_AMPM = r"(?:\s*(?P<ampm>[AaPp]\.?\s?[Mm]\.?))?"

# WhatsApp iOS: [31/12/23, 10:30:45 PM] Name: text
_WA_BRACKET = re.compile(rf"^\[(?P<date>{_DATE}),?\s+(?P<time>{_TIME}){_AMPM}\]\s*(?P<rest>.*)$")
# WhatsApp Android (and many other exporters): 31/12/23, 10:30 pm - Name: text
_WA_DASH = re.compile(rf"^(?P<date>{_DATE}),?\s+(?P<time>{_TIME}){_AMPM}\s*[-–—]\s+(?P<rest>.*)$")
# Telegram copied text header: "Name, [31.12.2023 22:30]"
_TG_HEADER = re.compile(rf"^(?P<sender>[^\[\]]{{1,80}}?),\s*\[(?P<date>{_DATE}),?\s+(?P<time>{_TIME}){_AMPM}\]\s*$")
# Telegram/other: "[31.12.2023 22:30] Name: text"
_TG_INLINE = re.compile(rf"^\[(?P<date>{_DATE})\s+(?P<time>{_TIME}){_AMPM}\]\s*(?P<rest>[^:]{{1,80}}:\s.*)$")
# DiscordChatExporter TXT header: "[12/31/2023 10:30 PM] name"
_DISCORD_HEADER = re.compile(rf"^\[(?P<date>{_DATE})\s+(?P<time>{_TIME}){_AMPM}\]\s+(?P<sender>[^:\[\]]{{1,80}})$")
# Generic with ISO-ish timestamp: "[2023-12-31 22:30:45] Name: text" or "2023-12-31T22:30 Name: text"
# (These patterns run on every line of an upload. Each run of spaces has exactly one way to match,
# so a crafted line can't make the regex engine backtrack for minutes.)
_GENERIC_TS = re.compile(
    r"^\[?(?P<ts>\d{4}-\d{2}-\d{2}[ T]\d{1,2}:\d{2}(?::\d{2})?|\d{1,2}[./\-]\d{1,2}[./\-]\d{2,4}[ ,]+\d{1,2}:\d{2}(?::\d{2})?)\]?"
    r"[ \t]*(?:[-–][ \t]*)?(?P<sender>[^:\s][^:\n]{0,59}?):\s+(?P<text>.*)$"
)
# Plain "Name: text"
_GENERIC_PLAIN = re.compile(r"^(?P<sender>[^:\n]{1,40}?):\s+(?P<text>\S.*)$")

_SENDER_SPLIT = re.compile(r"^(?P<sender>[^:]{1,80}?):\s?(?P<text>.*)$", re.DOTALL)

_MEDIA_RE = re.compile(
    r"^(?:<media omitted>|<attached:.*>|(?:image|video|audio|sticker|gif|document|contact card|"
    r"photo|voice message|file) omitted|null|.+\(file attached\)|location: https?://\S+|"
    r"live location shared|missed (?:group )?(?:voice|video) call|(?:voice|video) call(?:,.*)?|"
    r"view once (?:photo|video|message)|<[^<>]{2,40}>)$",
    re.IGNORECASE,
)
_DELETED_RE = re.compile(
    r"^(?:this message was deleted\.?|you deleted this message\.?|message deleted|"
    r"waiting for this message.*|this message has been deleted\.?)$",
    re.IGNORECASE,
)
_EDITED_SUFFIX = re.compile(r"<this message was edited>\s*$", re.IGNORECASE)  # surrounding spaces: .strip()

# System notices that look like "Name: text" lines but are not messages
_SYSTEM_SENDERS = re.compile(
    r"(?:\bchanged (?:the )?(?:subject|group|this group)|\badded\b|\bremoved\b|\bleft$|\bjoined\b|"
    r"\bcreated group\b|security code|end-to-end encrypted|disappearing messages)",
    re.IGNORECASE,
)


def _clean(line: str) -> str:
    return _SPACES_RE.sub(" ", _INVISIBLE_RE.sub("", line)).rstrip("\r")


def _clean_sender(sender: str) -> str:
    sender = _INVISIBLE_RE.sub("", sender).strip()
    sender = re.sub(r"^~\s*", "", sender)  # WhatsApp marks non-contacts as "~ Name"
    return re.sub(r"\s+", " ", sender).strip()


def _close(messages: List[Dict], current: Optional[Dict]) -> None:
    """
    Finish a message. While parsing, a message keeps its lines in a list that is joined once here:
    adding each line to a growing string would copy the whole message for every line.
    """
    if current is not None:
        current["message"] = "\n".join(current["message"])
        messages.append(current)


def _classify(text: str) -> Tuple[str, str]:
    text = _EDITED_SUFFIX.sub("", text).strip()
    if not text:
        return "media", "<media>"
    if _DELETED_RE.match(text):
        return "deleted", text
    if _MEDIA_RE.match(text):
        return "media", text
    return "text", text


# ─────────────────────────────────────────────────────────────────────────────
# Date / time handling
# ─────────────────────────────────────────────────────────────────────────────

def _split_date(date_str: str) -> Optional[Tuple[int, int, int, str]]:
    parts = re.split(r"[./\-]", date_str)
    if len(parts) != 3 or not all(p.isdigit() for p in parts):
        return None
    sep = re.search(r"[./\-]", date_str).group(0)
    return int(parts[0]), int(parts[1]), int(parts[2]), sep


def detect_date_order(samples: List[Tuple[str, Optional[str]]]) -> str:
    """
    Decide how to read numeric dates: 'DMY', 'MDY' or 'YMD'.
    samples: (date_str, ampm) tuples from message headers in file order.
    """
    firsts, seconds, seps, ampms = [], [], set(), []
    for date_str, ampm in samples:
        split = _split_date(date_str)
        if not split:
            continue
        a, b, _, sep = split
        if a > 31 or len(date_str.split(sep)[0]) == 4:
            return "YMD"
        firsts.append(a)
        seconds.append(b)
        seps.add(sep)
        if ampm:
            ampms.append(ampm)
    if any(a > 12 for a in firsts):
        return "DMY"
    if any(b > 12 for b in seconds):
        return "MDY"

    # Ambiguous (every day ≤ 12): pick the reading in which the chat is chronological
    def inversions(order: str) -> int:
        prev, count = None, 0
        for a, b in zip(firsts, seconds):
            key = (b, a) if order == "DMY" else (a, b)
            if prev and key < prev:
                count += 1
            prev = key
        return count

    inv_dmy, inv_mdy = inversions("DMY"), inversions("MDY")
    if inv_dmy != inv_mdy:
        return "DMY" if inv_dmy < inv_mdy else "MDY"
    if "." in seps:
        return "DMY"
    # Uppercase AM/PM is the US (month-first) convention; lowercase am/pm or 24h → day-first
    if ampms and all(x.replace(".", "").replace(" ", "").isupper() for x in ampms):
        return "MDY"
    return "DMY"


def _to_datetime(date_str: str, time_str: str, ampm: Optional[str], order: str) -> Optional[datetime]:
    split = _split_date(date_str)
    if not split:
        return None
    a, b, c, _ = split
    if order == "YMD":
        year, month, day = a, b, c
    elif order == "MDY":
        month, day, year = a, b, c
    else:
        day, month, year = a, b, c
    if year < 100:
        year += 2000

    t = re.split(r"[:.]", time_str)
    hour, minute = int(t[0]), int(t[1])
    second = int(t[2]) if len(t) > 2 else 0
    if ampm:
        marker = ampm.replace(".", "").replace(" ", "").lower()
        if marker.startswith("p") and hour < 12:
            hour += 12
        elif marker.startswith("a") and hour == 12:
            hour = 0
    try:
        return datetime(year, month, day, hour, minute, second)
    except ValueError:
        try:  # a single mis-ordered date (e.g. corrupted line): try swapping day and month
            return datetime(year, day, month, hour, minute, second)
        except ValueError:
            return None


_GENERIC_TS_FORMATS = [
    "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M",
    "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M", "%d.%m.%Y %H:%M:%S", "%d.%m.%Y %H:%M",
    "%d-%m-%Y %H:%M:%S", "%d-%m-%Y %H:%M", "%m/%d/%Y %H:%M", "%d/%m/%y %H:%M",
]


def _parse_generic_ts(ts: str) -> Optional[datetime]:
    ts = re.sub(r"[ ,]+", " ", ts.strip())
    for fmt in _GENERIC_TS_FORMATS:
        try:
            return datetime.strptime(ts, fmt)
        except ValueError:
            continue
    return None


# ─────────────────────────────────────────────────────────────────────────────
# Parser
# ─────────────────────────────────────────────────────────────────────────────

class ChatParser:
    """Chat export parser (stateless; safe to use from worker threads)."""

    SAMPLE_LINES = 400

    # ── Detection ────────────────────────────────────────────────────────────

    @staticmethod
    def _looks_like_json(content: str) -> bool:
        head = content.lstrip()[:2000]
        return head.startswith("{") and '"messages"' in content[:200000] or head.startswith("[{")

    @staticmethod
    def detect_format(content: str) -> str:
        """Return 'whatsapp', 'telegram', 'discord', 'generic' or 'unknown'."""
        if ChatParser._looks_like_json(content):
            return "telegram"
        lines = [_clean(l) for l in content.splitlines()[:ChatParser.SAMPLE_LINES * 3]]
        lines = [l.strip() for l in lines if l.strip()][:ChatParser.SAMPLE_LINES]
        if not lines:
            return "unknown"
        def wa_line(l: str) -> bool:
            m = _WA_BRACKET.match(l) or _WA_DASH.match(l)
            return bool(m and ":" in m.group("rest"))

        scores = {
            "whatsapp": sum(1 for l in lines if wa_line(l)),
            "telegram": sum(1 for l in lines if _TG_HEADER.match(l) or _TG_INLINE.match(l)),
            "discord": sum(1 for l in lines if _DISCORD_HEADER.match(l)),
            "generic": sum(1 for l in lines if _GENERIC_TS.match(l) or _GENERIC_PLAIN.match(l)),
        }
        # WhatsApp bracket lines also match the Telegram inline pattern; prefer WhatsApp on ties
        best = max(("whatsapp", "telegram", "discord", "generic"), key=lambda k: scores[k])
        if scores[best] == 0:
            return "unknown"
        if best == "generic" and scores["whatsapp"] >= scores["generic"] * 0.5:
            return "whatsapp"
        return best

    # ── WhatsApp ─────────────────────────────────────────────────────────────

    @staticmethod
    def _wa_match(line: str):
        return _WA_BRACKET.match(line) or _WA_DASH.match(line)

    @staticmethod
    def parse_whatsapp(content: str, date_order: Optional[str] = None, platform: str = "whatsapp") -> Tuple[List[Dict], str]:
        lines = content.splitlines()
        if not date_order:
            samples = []
            for raw in lines:
                m = ChatParser._wa_match(_clean(raw).strip())
                if m:
                    samples.append((m.group("date"), m.group("ampm")))
                    if len(samples) >= 3000:
                        break
            date_order = detect_date_order(samples)

        messages: List[Dict] = []
        current: Optional[Dict] = None
        for raw in lines:
            line = _clean(raw)
            stripped = line.strip()
            m = ChatParser._wa_match(stripped) if stripped else None
            ts = _to_datetime(m.group("date"), m.group("time"), m.group("ampm"), date_order) if m else None
            if m and ts:
                _close(messages, current)
                current = None
                rest = m.group("rest")
                split = _SENDER_SPLIT.match(rest)
                if not split or _SYSTEM_SENDERS.search(split.group("sender")) or len(split.group("sender")) > 60:
                    continue  # system notice ("Messages are end-to-end encrypted", "X added Y", …)
                sender = _clean_sender(split.group("sender"))
                if not sender:
                    continue
                first = split.group("text").strip()
                current = {"timestamp": ts, "sender": sender, "message": [first] if first else [], "platform": platform}
            elif current is not None:
                text = line.strip()
                if current["message"] or text:  # blank lines before the text are dropped, later ones kept
                    current["message"].append(text)
        _close(messages, current)
        return ChatParser._finalise(messages), date_order

    # ── Telegram ─────────────────────────────────────────────────────────────

    @staticmethod
    def parse_telegram_json(content: str) -> List[Dict]:
        data = json.loads(content)
        if isinstance(data, dict) and "messages" not in data and isinstance(data.get("chats"), dict):
            chats = data["chats"].get("list") or []
            data = max(chats, key=lambda c: len(c.get("messages") or []), default={})
        raw_messages = data.get("messages", []) if isinstance(data, dict) else data
        messages = []
        for m in raw_messages or []:
            if not isinstance(m, dict) or m.get("type", "message") != "message":
                continue
            text = m.get("text", "")
            if isinstance(text, list):
                text = "".join(part if isinstance(part, str) else str(part.get("text", "")) for part in text)
            sender = m.get("from") or m.get("actor") or "Unknown"
            try:
                ts = datetime.fromisoformat(str(m.get("date", "")).replace("Z", ""))
            except ValueError:
                continue
            has_media = any(m.get(k) for k in ("photo", "file", "media_type", "sticker_emoji", "poll"))
            if not str(text).strip() and has_media:
                text = "<media omitted>"
            messages.append({"timestamp": ts, "sender": str(sender), "message": str(text), "platform": "telegram"})
        return ChatParser._finalise(messages)

    @staticmethod
    def parse_telegram_text(content: str, date_order: Optional[str] = None) -> Tuple[List[Dict], str]:
        lines = content.splitlines()
        if not date_order:
            samples = []
            for raw in lines:
                stripped = _clean(raw).strip()
                m = _TG_HEADER.match(stripped) or _TG_INLINE.match(stripped)
                if m:
                    samples.append((m.group("date"), m.group("ampm")))
                if len(samples) >= 3000:
                    break
            date_order = detect_date_order(samples)

        messages, current = [], None
        for raw in lines:
            stripped = _clean(raw).strip()
            header = _TG_HEADER.match(stripped)
            inline = None if header else _TG_INLINE.match(stripped)
            m = header or inline
            ts = _to_datetime(m.group("date"), m.group("time"), m.group("ampm"), date_order) if m else None
            if m and ts:
                _close(messages, current)
                if header:
                    current = {"timestamp": ts, "sender": _clean_sender(header.group("sender")), "message": [], "platform": "telegram"}
                else:
                    split = _SENDER_SPLIT.match(inline.group("rest"))
                    first = split.group("text").strip()
                    current = {"timestamp": ts, "sender": _clean_sender(split.group("sender")),
                               "message": [first] if first else [], "platform": "telegram"}
            elif current is not None and stripped:
                current["message"].append(stripped)
        _close(messages, current)
        return ChatParser._finalise([m for m in messages if m["message"]]), date_order

    # ── Discord ──────────────────────────────────────────────────────────────

    @staticmethod
    def parse_discord(content: str, date_order: Optional[str] = None) -> Tuple[List[Dict], str]:
        lines = content.splitlines()
        if not date_order:
            samples = [(m.group("date"), m.group("ampm")) for m in
                       (_DISCORD_HEADER.match(_clean(l).strip()) for l in lines[:20000]) if m]
            date_order = detect_date_order(samples[:3000])
        messages, current = [], None
        for raw in lines:
            stripped = _clean(raw).strip()
            m = _DISCORD_HEADER.match(stripped)
            ts = _to_datetime(m.group("date"), m.group("time"), m.group("ampm"), date_order) if m else None
            if m and ts:
                _close(messages, current)
                current = {"timestamp": ts, "sender": _clean_sender(m.group("sender")), "message": [], "platform": "discord"}
            elif current is not None and stripped and not stripped.startswith("{Attachments}"):
                current["message"].append(stripped)
        _close(messages, current)
        return ChatParser._finalise([m for m in messages if m["message"]]), date_order

    # ── Generic ──────────────────────────────────────────────────────────────

    @staticmethod
    def parse_generic(content: str) -> Tuple[List[Dict], bool]:
        """Returns (messages, has_timestamps)."""
        messages: List[Dict] = []
        current = None
        timestamps_found = 0
        for raw in content.splitlines():
            stripped = _clean(raw).strip()
            if not stripped:
                continue
            m = _GENERIC_TS.match(stripped)
            ts = _parse_generic_ts(m.group("ts")) if m else None
            if m and ts:
                timestamps_found += 1
                _close(messages, current)
                current = {"timestamp": ts, "sender": _clean_sender(m.group("sender")),
                           "message": [m.group("text").strip()], "platform": "generic"}
                continue
            p = _GENERIC_PLAIN.match(stripped)
            if p and not re.search(r"https?$|^\d+$", p.group("sender").strip()) and len(p.group("sender").split()) <= 5:
                _close(messages, current)
                current = {"timestamp": None, "sender": _clean_sender(p.group("sender")),
                           "message": [p.group("text").strip()], "platform": "generic"}
            elif current is not None:
                current["message"].append(stripped)
        _close(messages, current)

        has_timestamps = bool(messages) and timestamps_found >= 0.8 * len(messages)
        if not has_timestamps:
            # No usable timestamps: keep the order, space messages one minute apart
            base = datetime.utcnow().replace(microsecond=0) - timedelta(minutes=len(messages))
            for i, msg in enumerate(messages):
                msg["timestamp"] = base + timedelta(minutes=i)
        else:
            last = None
            for msg in messages:
                if msg["timestamp"] is None:
                    msg["timestamp"] = last or datetime.utcnow().replace(microsecond=0)
                last = msg["timestamp"]
        return ChatParser._finalise(messages), has_timestamps

    # ── Common ───────────────────────────────────────────────────────────────

    @staticmethod
    def _finalise(messages: List[Dict]) -> List[Dict]:
        out = []
        for msg in messages:
            sender = _clean_sender(msg.get("sender") or "")
            if not sender:
                continue
            kind, text = _classify(msg.get("message") or "")
            out.append({**msg, "sender": sender, "message": text, "kind": kind})
        return out

    @staticmethod
    def parse_with_meta(content: str, format_type: Optional[str] = None, date_order: Optional[str] = None) -> Dict:
        """
        Parse an export. Returns {messages, format, date_order, has_timestamps}.
        `date_order` lets later parts of a chunked upload reuse part 0's DD/MM decision.
        """
        content = content or ""
        detected = ChatParser.detect_format(content)
        fmt = (format_type or "").lower() or detected
        if fmt in ("auto", "unknown", "imessage", "generic", "other"):
            fmt = detected
        has_timestamps = True

        if fmt == "telegram" and ChatParser._looks_like_json(content):
            try:
                messages = ChatParser.parse_telegram_json(content)
            except (ValueError, TypeError) as e:
                logger.warning(f"Telegram JSON could not be parsed: {e}")
                messages = []
        elif fmt == "whatsapp" or (fmt == "telegram" and detected == "whatsapp"):
            messages, date_order = ChatParser.parse_whatsapp(content, date_order, platform=fmt)
        elif fmt == "telegram":
            messages, date_order = ChatParser.parse_telegram_text(content, date_order)
            if not messages:  # e.g. "31.12.2023 22:30 - Name: text"
                messages, date_order = ChatParser.parse_whatsapp(content, date_order, platform="telegram")
        elif fmt == "discord":
            messages, date_order = ChatParser.parse_discord(content, date_order)
        else:
            messages, has_timestamps = ChatParser.parse_generic(content)
            fmt = "generic"

        if not messages and fmt != detected and detected != "unknown":
            # The user picked the wrong format: fall back to what the content looks like
            return ChatParser.parse_with_meta(content, detected, date_order)

        return {"messages": messages, "format": fmt, "date_order": date_order, "has_timestamps": has_timestamps}

    @staticmethod
    def parse(content: str, format_type: Optional[str] = None) -> Tuple[List[Dict], str]:
        """Backward compatible: (messages, detected_format)."""
        result = ChatParser.parse_with_meta(content, format_type)
        return result["messages"], result["format"]


# Singleton instance
chat_parser = ChatParser()
