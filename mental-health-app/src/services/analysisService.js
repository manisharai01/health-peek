import api from './api';
import { CONFIG } from '../config';
import { splitChatIntoParts, isJsonChat } from '../utils/chatImport';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const tzOffset = () => new Date().getTimezoneOffset();

export const TELEGRAM_TOO_LARGE =
  'This Telegram export is too large to import in one go. ' +
  'Please export a shorter date range from Telegram and try again.';

// Retry network errors, timeouts and 5xx (server waking up / restarting) — never 4xx.
async function withRetry(request, attempts = 4) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      const transient = error?.code === 'NETWORK' || error?.code === 'TIMEOUT' || (error?.status >= 500);
      if (!transient || attempt >= attempts) throw error;
      await sleep(2000 * 2 ** (attempt - 1));
    }
  }
}

const analysisService = {
  async analyzeMessage(message, language = null) {
    const body = { message };
    if (language) body.language = language;
    return api.post('/analysis/analyze', body);
  },

  async analyzeBulkMessages(messages) {
    return api.post('/analysis/analyze-bulk', { messages });
  },

  async getAnalysisHistory(limit = 50, offset = 0) {
    return api.get('/analysis/history', { limit, offset });
  },

  async getAnalysisById(id) {
    return api.get(`/analysis/history/${id}`);
  },

  async deleteAnalysis(id) {
    return api.delete(`/analysis/history/${id}`);
  },

  async deleteAnalysesByDate(date) {
    return api.delete(`/analysis/history/by-date/${date}`, { tz_offset: tzOffset() });
  },

  /** Participants / format of a chat, from its first CHAT_PREVIEW_CHARS characters. */
  async previewChat(content, formatType = null) {
    const body = { content: content.slice(0, CONFIG.CHAT_PREVIEW_CHARS) };
    if (formatType) body.format_type = formatType;
    return api.post('/analysis/import-chat/preview', body, { timeout: CONFIG.UPLOAD_TIMEOUT });
  },

  /**
   * Chunked import: start → upload parts in order → finish → poll until done.
   * @param {string} content            full chat text
   * @param {object} options            { fileName, formatType, currentUserName, language }
   * @param {(p: {stage: 'upload'|'analyze', done: number, total: number}) => void} onProgress
   * @param {{cancelled: boolean}} [signal]  set signal.cancelled = true to stop polling
   * @returns {Promise<object>} ChatAnalysisResponse
   */
  async importChatInParts(content, options = {}, onProgress = () => {}, signal = {}) {
    const { fileName, formatType, currentUserName, language } = options;
    const json = isJsonChat(content, fileName);
    if (json && content.length > CONFIG.CHAT_DEFAULT_PART_CHARS) throw new Error(TELEGRAM_TOO_LARGE);

    // tz_offset: the export's timestamps are in this phone's local time
    const startBody = { tz_offset: tzOffset() };
    if (formatType) startBody.format_type = formatType;
    if (currentUserName) startBody.current_user_name = currentUserName;
    if (language) startBody.language = language;

    const started = await withRetry(() => api.post('/analysis/import-chat/start', startBody));
    const importId = started?.import_id;
    if (!importId) throw new Error('The server did not start the import. Please try again.');
    const maxChars = Math.min(
      CONFIG.CHAT_DEFAULT_PART_CHARS,
      started.max_chunk_chars || CONFIG.CHAT_DEFAULT_PART_CHARS,
    );

    if (json && content.length > maxChars) throw new Error(TELEGRAM_TOO_LARGE);
    const parts = json ? [content] : splitChatIntoParts(content, maxChars);

    for (let index = 0; index < parts.length; index++) {
      if (signal.cancelled) throw new Error('Import cancelled.');
      onProgress({ stage: 'upload', done: index, total: parts.length });
      await withRetry(() => api.post(
        `/analysis/import-chat/${importId}/chunk`,
        { index, content: parts[index] },
        { timeout: CONFIG.UPLOAD_TIMEOUT },
      ));
    }
    onProgress({ stage: 'upload', done: parts.length, total: parts.length });

    await withRetry(() => api.post(`/analysis/import-chat/${importId}/finish`));
    onProgress({ stage: 'analyze', done: 0, total: 0 });

    const deadline = Date.now() + CONFIG.CHAT_IMPORT_TIMEOUT;
    while (Date.now() < deadline) {
      if (signal.cancelled) throw new Error('Import cancelled.');
      await sleep(CONFIG.CHAT_POLL_INTERVAL);
      const status = await withRetry(() => api.get(`/analysis/import-chat/${importId}`));
      if (status?.status === 'done') {
        if (!status.result) throw new Error('The analysis finished but no result was returned. Check Chat History.');
        return status.result;
      }
      if (status?.status === 'failed') {
        throw new Error(status.error || 'Chat analysis failed. Please try again.');
      }
      onProgress({ stage: 'analyze', done: status?.processed || 0, total: status?.total || 0 });
    }
    throw new Error('Chat analysis is taking too long. Check Chat History in a few minutes.');
  },

  // Legacy single-request import (kept for small pasted chats / backwards compatibility)
  async importChat(content, formatType, currentUserName, language = null) {
    const body = { content };
    if (formatType) body.format_type = formatType;
    if (currentUserName) body.current_user_name = currentUserName;
    if (language) body.language = language;
    return api.post('/analysis/import-chat', body, { timeout: CONFIG.UPLOAD_TIMEOUT });
  },

  async getChatHistory(limit = 20, offset = 0) {
    return api.get('/analysis/chat-history', { limit, offset });
  },

  async getChatAnalysisById(id) {
    return api.get(`/analysis/chat-history/${id}`);
  },

  async deleteChatImport(chatId) {
    return api.delete(`/analysis/chat-history/${chatId}`);
  },
};

export default analysisService;
