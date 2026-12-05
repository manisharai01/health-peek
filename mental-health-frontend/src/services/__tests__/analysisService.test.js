import { splitChatIntoParts, isJsonChat, guessParticipant, previewTelegramJson } from '../analysisService';

const whatsappLine = (i) => `12/${(i % 28) + 1}/23, 10:${String(i % 60).padStart(2, '0')} PM - Asha: message number ${i}`;

describe('splitChatIntoParts', () => {
  it('keeps the whole text and never cuts a multi-line message in half', () => {
    const lines = [];
    for (let i = 0; i < 400; i++) {
      lines.push(whatsappLine(i));
      if (i % 7 === 0) lines.push('a continuation line of the same message');
    }
    const text = `${lines.join('\n')}\n`;
    const parts = splitChatIntoParts(text, 2000);

    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join('')).toBe(text);
    parts.slice(1).forEach((part) => {
      expect(part).toMatch(/^\d{1,2}\/\d{1,2}\/\d{2}, /);
    });
    parts.forEach((part) => expect(part.length).toBeLessThanOrEqual(2000));
  });

  it('returns a single part for short chats', () => {
    expect(splitChatIntoParts('A: hi\nB: hello\n', 1000)).toEqual(['A: hi\nB: hello\n']);
  });
});

describe('isJsonChat', () => {
  it('detects Telegram JSON by extension or content', () => {
    expect(isJsonChat('', 'result.json')).toBe(true);
    expect(isJsonChat('{"name":"x","messages":[]}', 'chat.txt')).toBe(true);
    expect(isJsonChat('12/31/23, 10:30 PM - A: hi', 'chat.txt')).toBe(false);
  });
});

describe('guessParticipant', () => {
  const participants = [{ name: 'Priya Sharma' }, { name: 'Rahul' }, { name: 'Priyanka' }];

  it('matches the full name, ignoring case and spacing', () => {
    expect(guessParticipant(participants, '  priya   SHARMA ')).toBe('Priya Sharma');
  });

  it('falls back to a unique first-name match', () => {
    expect(guessParticipant(participants, 'Rahul Verma')).toBe('Rahul');
  });

  it('returns null when unsure', () => {
    expect(guessParticipant(participants, 'Amit')).toBeNull();
    expect(guessParticipant(participants, '')).toBeNull();
    expect(guessParticipant([{ name: 'Al B' }, { name: 'Al C' }], 'Al D')).toBeNull();
  });
});

describe('previewTelegramJson', () => {
  it('counts messages per participant, most active first', () => {
    const json = JSON.stringify({
      name: 'Chat',
      messages: [
        { type: 'message', from: 'Asha', date: '2024-01-02T10:00:00', text: 'hi' },
        { type: 'message', from: 'Ravi', date: '2024-01-01T09:00:00', text: 'hey' },
        { type: 'message', from: 'Ravi', date: '2024-01-03T09:00:00', text: 'how are you' },
        { type: 'service', actor: 'Ravi', action: 'pin_message' },
      ],
    });
    const preview = previewTelegramJson(json);
    expect(preview.participants).toEqual([
      { name: 'Ravi', message_count: 2 },
      { name: 'Asha', message_count: 1 },
    ]);
    expect(preview.total_messages).toBe(3);
    expect(preview.date_range).toEqual({ start: '2024-01-01T09:00:00', end: '2024-01-03T09:00:00' });
  });

  it('returns null for invalid or non-chat JSON', () => {
    expect(previewTelegramJson('{not json')).toBeNull();
    expect(previewTelegramJson('{"messages": []}')).toBeNull();
    expect(previewTelegramJson('[1,2,3]')).toBeNull();
  });
});
