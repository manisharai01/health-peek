import { ApiService, ApiError, UPLOAD_TIMEOUT_MS, getTzOffset } from './base';

// Chats are uploaded in parts of at most this many characters (the server's max_chunk_chars wins)
export const CHAT_PART_CHARS = 1000000;
// Only the beginning of a chat is sent to the preview endpoint
export const CHAT_PREVIEW_CHARS = 300000;
// A new chat message starts with a date, e.g. "12/31/23, 10:30 PM - ", "[31.12.2023 ", "2023-12-31 "
const MESSAGE_START = /^[‎‏]?\[?\d{1,4}[./-]\d{1,2}[./-]\d{1,4}/;
// Long chats can take a while to analyze on the free-tier server
const IMPORT_TIMEOUT_MS = 60 * 60 * 1000;
const POLL_INTERVAL_MS = 1500;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** True for a Telegram Desktop JSON export (result.json). */
export const isJsonChat = (text, fileName = '') => {
  if (/\.json$/i.test(fileName || '')) return true;
  const head = (text || '').trimStart().slice(0, 2000);
  return head.startsWith('{') && head.includes('"messages"');
};

// Split a chat at message boundaries so a multi-line message never straddles two parts
export const splitChatIntoParts = (text, maxChars = CHAT_PART_CHARS) => {
  const parts = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length);
    if (end < text.length) {
      let cut = text.lastIndexOf('\n', end - 1);
      while (cut > start && !MESSAGE_START.test(text.slice(cut + 1, cut + 25))) {
        cut = text.lastIndexOf('\n', cut - 1);
      }
      if (cut <= start) cut = text.lastIndexOf('\n', end - 1); // no message start found: any line break
      if (cut > start) end = cut + 1;
    }
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
};

// Retry network errors, timeouts and 5xx responses (e.g. the server waking up), never 4xx
const withRetry = async (request, attempts = 5) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      const transient = error instanceof ApiError ? error.isTransient : error instanceof TypeError;
      if (!transient || attempt >= attempts) throw error;
      await sleep(3000 * 2 ** (attempt - 1));
    }
  }
};

const normalizeName = (name) =>
  (name || '')
    .toLowerCase()
    .replace(/[‎‏‪-‮~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Best participant match for the signed-in user's name (full name, then first name). */
export const guessParticipant = (participants, fullName) => {
  const target = normalizeName(fullName);
  if (!target || !Array.isArray(participants)) return null;
  const names = participants.map((p) => p.name);
  const exact = names.find((n) => normalizeName(n) === target);
  if (exact) return exact;
  const first = target.split(' ')[0];
  if (first.length < 3) return null;
  const byFirst = names.filter((n) => normalizeName(n).split(' ')[0] === first);
  return byFirst.length === 1 ? byFirst[0] : null;
};

/**
 * Participants of a Telegram JSON export, read in the browser (a truncated JSON sample
 * can't be parsed by the server preview). Returns a preview-shaped object or null.
 */
export const previewTelegramJson = (text) => {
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
};

export class AnalysisService extends ApiService {
  // Single message analysis
  async analyzeMessage(message, language = null) {
    const body = { message };
    if (language) body.language = language;
    return this.request('/analysis/analyze', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async getSupportedLanguages() {
    return this.request('/analysis/languages');
  }

  async analyzeBulkMessages(messages, language = null) {
    const body = { messages };
    if (language) body.language = language;
    return this.request('/analysis/analyze-bulk', {
      method: 'POST',
      body: JSON.stringify(body),
      timeout: UPLOAD_TIMEOUT_MS,
    });
  }

  async getAnalysisHistory(limit = 50, offset = 0) {
    return this.get('/analysis/history', { limit, offset });
  }

  async getAnalysisById(analysisId) {
    return this.request(`/analysis/history/${encodeURIComponent(analysisId)}`);
  }

  async deleteAnalysis(analysisId) {
    return this.request(`/analysis/history/${encodeURIComponent(analysisId)}`, { method: 'DELETE' });
  }

  /** Delete every single-message analysis from one LOCAL calendar day (date = "YYYY-MM-DD"). */
  async deleteAnalysesByDate(date) {
    const params = new URLSearchParams({ tz_offset: String(getTzOffset()) });
    return this.request(`/analysis/history/by-date/${encodeURIComponent(date)}?${params}`, {
      method: 'DELETE',
    });
  }

  async deleteMultipleAnalyses(analysisIds) {
    return Promise.allSettled(analysisIds.map((id) => this.deleteAnalysis(id)));
  }

  // ── Chat import ──────────────────────────────────────────────────────────

  /** Participants / format of a chat, from the first part of the file. */
  async previewChat(content, formatType = null) {
    return this.request('/analysis/import-chat/preview', {
      method: 'POST',
      body: JSON.stringify({
        content: content.slice(0, CHAT_PREVIEW_CHARS),
        format_type: formatType || null,
      }),
      timeout: UPLOAD_TIMEOUT_MS,
    });
  }

  // Legacy single-request import (small chats only)
  async importChat(data) {
    return this.request('/analysis/import-chat', {
      method: 'POST',
      body: JSON.stringify(data),
      timeout: UPLOAD_TIMEOUT_MS,
    });
  }

  /**
   * Import a chat of any size: upload it in parts, then wait for the server to analyze it.
   * A Telegram JSON export is always sent as one part.
   * onProgress receives { stage: 'upload' | 'analyze', done, total }.
   */
  async importChatInParts(content, options, onProgress = () => {}, { fileName = '' } = {}) {
    const json = isJsonChat(content, fileName);
    if (json && content.length > CHAT_PART_CHARS) {
      throw new ApiError(
        'This Telegram export is too large to import in one go. Please export a shorter date range and try again.'
      );
    }

    const start = await withRetry(() => this.request('/analysis/import-chat/start', {
      method: 'POST',
      body: JSON.stringify(options),
    }));
    const importId = start?.import_id;
    if (!importId) throw new ApiError('The server did not start the import. Please try again.');

    const maxChars = Math.min(CHAT_PART_CHARS, start.max_chunk_chars || CHAT_PART_CHARS);
    if (json && content.length > maxChars) {
      throw new ApiError(
        'This Telegram export is too large to import in one go. Please export a shorter date range and try again.'
      );
    }
    const parts = json ? [content] : splitChatIntoParts(content, maxChars);

    for (let index = 0; index < parts.length; index++) {
      onProgress({ stage: 'upload', done: index, total: parts.length });
      await withRetry(() => this.request(`/analysis/import-chat/${importId}/chunk`, {
        method: 'POST',
        body: JSON.stringify({ index, content: parts[index] }),
        timeout: UPLOAD_TIMEOUT_MS,
      }));
    }

    onProgress({ stage: 'analyze', done: 0, total: 0 });
    await withRetry(() => this.request(`/analysis/import-chat/${importId}/finish`, { method: 'POST' }));

    const deadline = Date.now() + IMPORT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(POLL_INTERVAL_MS);
      const status = await withRetry(() => this.request(`/analysis/import-chat/${importId}`));
      if (status?.status === 'done') {
        if (!status.result) throw new ApiError('The analysis finished but no result was returned. Check Chat History.');
        return status.result;
      }
      if (status?.status === 'failed') {
        throw new ApiError(status.error || 'Chat analysis failed. Please try again.');
      }
      onProgress({ stage: 'analyze', done: status?.processed || 0, total: status?.total || 0 });
    }
    throw new ApiError('Chat analysis is taking too long. Please check Chat History later.');
  }

  async getChatAnalysisHistory(limit = 20, offset = 0) {
    return this.get('/analysis/chat-history', { limit, offset });
  }

  async getChatAnalysisById(analysisId) {
    return this.request(`/analysis/chat-history/${encodeURIComponent(analysisId)}`);
  }

  async deleteChatImport(chatId) {
    return this.request(`/analysis/chat-history/${encodeURIComponent(chatId)}`, { method: 'DELETE' });
  }
}

export const analysisService = new AnalysisService();
