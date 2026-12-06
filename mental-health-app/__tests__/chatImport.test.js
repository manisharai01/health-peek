import {
  normalizeChatText,
  splitChatIntoParts,
  isJsonChat,
  looksLikeZip,
  firstLines,
  fileNameFromUri,
  guessParticipant,
  previewTelegramJson,
  chatFormatLabel,
} from '../src/utils/chatImport';

const whatsappChat = (count) => Array.from({ length: count }, (_, i) =>
  `12/03/24, 9:${String(i % 60).padStart(2, '0')} PM - ${i % 2 ? 'Ravi' : 'Asha'}: message number ${i}\nsecond line of message ${i}`,
).join('\n');

describe('normalizeChatText', () => {
  it('strips the BOM and normalises line endings', () => {
    expect(normalizeChatText('﻿a\r\nb\rc\n')).toBe('a\nb\nc\n');
    expect(normalizeChatText(null)).toBe('');
  });
});

describe('splitChatIntoParts', () => {
  it('returns the text unchanged when it fits', () => {
    expect(splitChatIntoParts('short chat', 1000)).toEqual(['short chat']);
  });

  it('never exceeds the limit and loses nothing', () => {
    const text = whatsappChat(400);
    const parts = splitChatIntoParts(text, 2000);
    expect(parts.length).toBeGreaterThan(1);
    parts.forEach((p) => expect(p.length).toBeLessThanOrEqual(2000));
    expect(parts.join('')).toBe(text);
  });

  it('cuts right before a line that starts a new message', () => {
    const parts = splitChatIntoParts(whatsappChat(200), 1500);
    parts.slice(1).forEach((p) => expect(p).toMatch(/^\d{1,2}\/\d{1,2}\/\d{2}, /));
  });

  it('hard-splits a single line longer than the limit', () => {
    const parts = splitChatIntoParts('x'.repeat(25), 10);
    expect(parts).toEqual(['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)]);
  });
});

describe('format detection helpers', () => {
  it('recognises Telegram JSON exports', () => {
    expect(isJsonChat('', 'result.json')).toBe(true);
    expect(isJsonChat('{\n "name": "Chat", "messages": []}', 'export.txt')).toBe(true);
    expect(isJsonChat('12/03/24, 9:15 PM - Asha: hi', 'chat.txt')).toBe(false);
  });

  it('recognises zip archives by name or content', () => {
    expect(looksLikeZip('WhatsApp Chat.zip', '')).toBe(true);
    expect(looksLikeZip('shared', 'PK\u0003\u0004rest')).toBe(true);
    expect(looksLikeZip('chat.txt', 'hello')).toBe(false);
  });

  it('labels formats for display', () => {
    expect(chatFormatLabel('whatsapp_android')).toBe('WhatsApp');
    expect(chatFormatLabel('telegram')).toBe('Telegram');
    expect(chatFormatLabel('something_else')).toBe('Chat');
    expect(chatFormatLabel(null)).toBe('Chat');
  });
});

describe('firstLines', () => {
  it('returns the first non-empty lines, truncated', () => {
    const lines = firstLines(`a\n\n  b  \n${'c'.repeat(200)}\nd`, 3, 10);
    expect(lines).toEqual(['a', 'b', `${'c'.repeat(10)}…`]);
  });
});

describe('fileNameFromUri', () => {
  it('decodes the last path segment when it looks like a file name', () => {
    expect(fileNameFromUri('file:///cache/WhatsApp%20Chat%20with%20Asha.txt')).toBe('WhatsApp Chat with Asha.txt');
    expect(fileNameFromUri('content://com.whatsapp.provider.media/export_chat/123')).toBeNull();
    expect(fileNameFromUri(null)).toBeNull();
  });
});

describe('guessParticipant', () => {
  const participants = [{ name: 'Asha Rao' }, { name: 'Ravi Kumar' }, { name: 'Ravindra' }];

  it('matches the full name ignoring case and spacing', () => {
    expect(guessParticipant(participants, '  asha   rao ')).toBe('Asha Rao');
  });

  it('matches a unique first name only', () => {
    expect(guessParticipant(participants, 'Asha Sharma')).toBe('Asha Rao');
    expect(guessParticipant([{ name: 'Ravi K' }, { name: 'Ravi S' }], 'Ravi')).toBeNull();
    expect(guessParticipant(participants, '')).toBeNull();
  });
});

describe('previewTelegramJson', () => {
  it('counts messages per sender', () => {
    const json = JSON.stringify({
      messages: [
        { type: 'message', from: 'Asha', date: '2024-01-02T10:00:00' },
        { type: 'message', from: 'Ravi', date: '2024-01-01T09:00:00' },
        { type: 'message', from: 'Asha', date: '2024-01-03T11:00:00' },
        { type: 'service', actor: 'Asha' },
      ],
    });
    const preview = previewTelegramJson(json);
    expect(preview.participants).toEqual([
      { name: 'Asha', message_count: 2 },
      { name: 'Ravi', message_count: 1 },
    ]);
    expect(preview.total_messages).toBe(3);
    expect(preview.date_range).toEqual({ start: '2024-01-01T09:00:00', end: '2024-01-03T11:00:00' });
  });

  it('returns null for invalid or unrelated JSON', () => {
    expect(previewTelegramJson('{oops')).toBeNull();
    expect(previewTelegramJson('{"messages": []}')).toBeNull();
  });
});
