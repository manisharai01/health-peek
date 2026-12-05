// Pure chat-import helpers (no react-native imports) so they can be unit tested.
// Kept in step with the web client (mental-health-frontend/src/services/analysisService.js).

// A new chat message line starts with a date, e.g. "12/31/23, 10:30 PM - ", "[31.12.2023 ",
// "2023-12-31 " (an invisible LRM/RLM mark may precede it in iOS exports).
const MESSAGE_START = /^[‎‏]?\[?\d{1,4}[./-]\d{1,2}[./-]\d{1,4}/;

/** Strip a UTF-8 BOM and normalise Windows / old Mac line endings. */
export function normalizeChatText(text) {
  if (!text) return '';
  return String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
}

/**
 * Split a chat into parts of at most `maxChars` characters, cutting only at line breaks and,
 * when possible, right before a line that starts a new message, so a multi-line message never
 * straddles two parts. A single line longer than `maxChars` is hard-split as a last resort.
 */
export function splitChatIntoParts(text, maxChars) {
  const limit = Math.max(1, Math.floor(maxChars || 1));
  const parts = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + limit, text.length);
    if (end < text.length) {
      let cut = text.lastIndexOf('\n', end - 1);
      while (cut > start && !MESSAGE_START.test(text.slice(cut + 1, cut + 26))) {
        cut = text.lastIndexOf('\n', cut - 1);
      }
      if (cut <= start) cut = text.lastIndexOf('\n', end - 1); // no message start: any line break
      if (cut > start) end = cut + 1;
    }
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}

/** Telegram Desktop "Export chat history" → JSON (result.json). Must be uploaded as one part. */
export function isJsonChat(text, fileName = '') {
  if (/\.json$/i.test(fileName || '')) return true;
  const head = (text || '').trimStart().slice(0, 2000);
  return head.startsWith('{') && head.includes('"messages"');
}

/** WhatsApp "Include media" exports are .zip archives, which cannot be read as text. */
export function looksLikeZip(name, text) {
  if (/\.zip$/i.test(name || '')) return true;
  return typeof text === 'string' && text.startsWith('PK\u0003\u0004');
}

/** First `count` non-empty lines, each truncated, for a small on-screen preview. */
export function firstLines(text, count = 6, maxLen = 140) {
  const source = text || '';
  const lines = [];
  let pos = 0;
  while (lines.length < count && pos < source.length) {
    let next = source.indexOf('\n', pos);
    if (next === -1) next = source.length;
    const line = source.slice(pos, next).trim();
    if (line) lines.push(line.length > maxLen ? `${line.slice(0, maxLen)}…` : line);
    pos = next + 1;
  }
  return lines;
}

/** Best-effort file name from a content:// or file:// uri (null when the uri has none). */
export function fileNameFromUri(uri) {
  if (!uri) return null;
  try {
    const clean = decodeURIComponent(String(uri).split('?')[0]);
    const last = clean.split('/').pop();
    return last && /\.[a-z0-9]{1,5}$/i.test(last) ? last : null;
  } catch {
    return null;
  }
}

const normalizeName = (name) =>
  (name || '')
    .toLowerCase()
    .replace(/[‎‏‪-‮~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Best participant match for the signed-in user's name (full name, then a unique first name). */
export function guessParticipant(participants, fullName) {
  const target = normalizeName(fullName);
  if (!target || !Array.isArray(participants)) return null;
  const names = participants.map((p) => p.name);
  const exact = names.find((n) => normalizeName(n) === target);
  if (exact) return exact;
  const first = target.split(' ')[0];
  if (first.length < 3) return null;
  const byFirst = names.filter((n) => normalizeName(n).split(' ')[0] === first);
  return byFirst.length === 1 ? byFirst[0] : null;
}

/**
 * Participants of a Telegram JSON export, read on the device (a truncated JSON sample can't be
 * parsed by the server preview). Returns an object shaped like the preview response, or null.
 */
export function previewTelegramJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const list = Array.isArray(data?.messages)
    ? data.messages
    : Array.isArray(data?.chats?.list?.[0]?.messages)
      ? data.chats.list[0].messages
      : null;
  if (!list) return null;
  const counts = new Map();
  let start = null;
  let end = null;
  list.forEach((m) => {
    if (!m || m.type !== 'message' || !m.from) return;
    counts.set(m.from, (counts.get(m.from) || 0) + 1);
    if (m.date) {
      if (!start || m.date < start) start = m.date;
      if (!end || m.date > end) end = m.date;
    }
  });
  if (counts.size === 0) return null;
  const participants = [...counts.entries()]
    .map(([name, message_count]) => ({ name, message_count }))
    .sort((a, b) => b.message_count - a.message_count);
  return {
    format_detected: 'telegram',
    participants,
    total_messages: participants.reduce((sum, p) => sum + p.message_count, 0),
    has_timestamps: !!start,
    date_range: start ? { start, end } : null,
    suggested_user: null,
  };
}

const FORMAT_LABELS = {
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  discord: 'Discord',
  imessage: 'iMessage',
  generic: 'Chat',
};

/** "whatsapp_android" → "WhatsApp"; unknown formats → "Chat". */
export function chatFormatLabel(format) {
  if (!format) return 'Chat';
  const key = String(format).toLowerCase();
  const base = Object.keys(FORMAT_LABELS).find((k) => key.startsWith(k));
  return base ? FORMAT_LABELS[base] : 'Chat';
}
