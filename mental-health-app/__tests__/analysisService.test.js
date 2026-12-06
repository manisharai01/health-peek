jest.mock('../src/config', () => {
  const actual = jest.requireActual('../src/config');
  return { CONFIG: { ...actual.CONFIG, CHAT_POLL_INTERVAL: 1, CHAT_IMPORT_TIMEOUT: 5000 } };
});

jest.mock('../src/services/api', () => ({
  __esModule: true,
  default: { post: jest.fn(), get: jest.fn(), delete: jest.fn() },
}));

import api from '../src/services/api';
import analysisService, { TELEGRAM_TOO_LARGE } from '../src/services/analysisService';
import { CONFIG } from '../src/config';

const chat = Array.from({ length: 120 }, (_, i) => `12/03/24, 9:15 PM - Asha: message ${i}`).join('\n');

const routePost = (handlers) => (endpoint, body) => {
  const key = Object.keys(handlers).find((k) => endpoint.endsWith(k));
  return Promise.resolve(key ? handlers[key](body) : {});
};

describe('analysisService.importChatInParts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('uploads the chat in ordered parts, then polls until the result is ready', async () => {
    api.post.mockImplementation(routePost({
      '/import-chat/start': () => ({ import_id: 'imp1', max_chunk_chars: 1000 }),
      '/finish': () => ({ status: 'processing' }),
    }));
    api.get
      .mockResolvedValueOnce({ status: 'processing', processed: 40, total: 120 })
      .mockResolvedValueOnce({ status: 'done', result: { analysis_id: 'chat-1' } });
    const progress = jest.fn();

    const result = await analysisService.importChatInParts(
      chat,
      { fileName: 'WhatsApp Chat.txt', currentUserName: 'Asha', language: 'hinglish' },
      progress,
    );

    expect(result).toEqual({ analysis_id: 'chat-1' });
    const [, startBody] = api.post.mock.calls[0];
    expect(startBody).toMatchObject({ current_user_name: 'Asha', language: 'hinglish' });
    expect(typeof startBody.tz_offset).toBe('number');

    const chunkCalls = api.post.mock.calls.filter(([endpoint]) => endpoint.includes('/chunk'));
    expect(chunkCalls.length).toBeGreaterThan(1);
    chunkCalls.forEach(([endpoint, body], index) => {
      expect(endpoint).toBe('/analysis/import-chat/imp1/chunk');
      expect(body.index).toBe(index);
      expect(body.content.length).toBeLessThanOrEqual(1000);
    });
    expect(chunkCalls.map(([, body]) => body.content).join('')).toBe(chat);
    expect(progress).toHaveBeenCalledWith({ stage: 'analyze', done: 40, total: 120 });
  });

  it('reports a failed analysis with the server message', async () => {
    api.post.mockImplementation(routePost({
      '/import-chat/start': () => ({ import_id: 'imp2', max_chunk_chars: 100000 }),
    }));
    api.get.mockResolvedValueOnce({ status: 'failed', error: 'No messages could be parsed.' });

    await expect(analysisService.importChatInParts(chat, {})).rejects.toThrow('No messages could be parsed.');
  });

  it('sends a Telegram JSON export as a single part', async () => {
    const json = JSON.stringify({ name: 'Chat', messages: [{ type: 'message', from: 'Asha', text: 'hi' }] });
    api.post.mockImplementation(routePost({
      '/import-chat/start': () => ({ import_id: 'imp3', max_chunk_chars: 100000 }),
    }));
    api.get.mockResolvedValueOnce({ status: 'done', result: { analysis_id: 'chat-3' } });

    await analysisService.importChatInParts(json, { fileName: 'result.json' });
    const chunkCalls = api.post.mock.calls.filter(([endpoint]) => endpoint.includes('/chunk'));
    expect(chunkCalls).toHaveLength(1);
    expect(chunkCalls[0][1]).toEqual({ index: 0, content: json });
  });

  it('refuses a Telegram export that is too large before uploading anything', async () => {
    const huge = `{"messages": "${'x'.repeat(CONFIG.CHAT_DEFAULT_PART_CHARS)}"}`;
    await expect(analysisService.importChatInParts(huge, { fileName: 'result.json' })).rejects.toThrow(TELEGRAM_TOO_LARGE);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('stops when cancelled', async () => {
    const signal = { cancelled: false };
    api.post.mockImplementation(routePost({
      '/import-chat/start': () => ({ import_id: 'imp4', max_chunk_chars: 500 }),
      '/chunk': () => {
        signal.cancelled = true;
        return {};
      },
    }));
    await expect(analysisService.importChatInParts(chat, {}, () => {}, signal)).rejects.toThrow('Import cancelled.');
    expect(api.post.mock.calls.filter(([endpoint]) => endpoint.includes('/chunk'))).toHaveLength(1);
  });

  it('previews only the beginning of the chat', async () => {
    api.post.mockResolvedValue({ participants: [] });
    await analysisService.previewChat('a'.repeat(CONFIG.CHAT_PREVIEW_CHARS + 50));
    const [endpoint, body] = api.post.mock.calls[0];
    expect(endpoint).toBe('/analysis/import-chat/preview');
    expect(body.content).toHaveLength(CONFIG.CHAT_PREVIEW_CHARS);
  });
});
