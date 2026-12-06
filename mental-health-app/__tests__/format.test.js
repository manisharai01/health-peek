import {
  formatErrorDetail,
  messageForStatus,
  parseLocalDate,
  formatBytes,
  formatNumber,
  formatDuration,
  capitalize,
  isRenderableImage,
} from '../src/utils/format';

describe('formatErrorDetail', () => {
  it('uses a string detail as is', () => {
    expect(formatErrorDetail({ detail: 'Incorrect email or password' }, 401)).toBe('Incorrect email or password');
  });

  it('turns FastAPI validation errors into readable lines', () => {
    const data = {
      detail: [
        { loc: ['body', 'password'], msg: 'String should have at least 6 characters', type: 'string_too_short' },
        { loc: ['body', 'email'], msg: 'Value error, value is not a valid email address', type: 'value_error' },
      ],
    };
    expect(formatErrorDetail(data, 422)).toBe(
      'Password: String should have at least 6 characters\nEmail: value is not a valid email address',
    );
  });

  it('falls back to a message for the status', () => {
    expect(formatErrorDetail(null, 429)).toBe(messageForStatus(429));
    expect(formatErrorDetail({}, 503)).toBe(messageForStatus(503));
    expect(formatErrorDetail(undefined, 418)).toBe('Request failed (HTTP 418).');
  });
});

describe('parseLocalDate', () => {
  it('parses YYYY-MM-DD as local midnight', () => {
    const d = parseLocalDate('2024-03-05');
    expect(d.getFullYear()).toBe(2024);
    expect(d.getMonth()).toBe(2);
    expect(d.getDate()).toBe(5);
    expect(d.getHours()).toBe(0);
  });

  it('returns null for empty or invalid input', () => {
    expect(parseLocalDate('')).toBeNull();
    expect(parseLocalDate('not a date')).toBeNull();
  });
});

describe('small formatters', () => {
  it('formats sizes, numbers and durations', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatNumber(1234567)).toBe('1,234,567');
    expect(formatDuration(0.5)).toBe('< 1 min');
    expect(formatDuration(45)).toBe('45 min');
    expect(formatDuration(90)).toBe('1.5 hrs');
    expect(formatDuration(2880)).toBe('2.0 days');
    expect(formatDuration(null)).toBe('N/A');
    expect(capitalize('chat_import')).toBe('Chat import');
  });

  it('only accepts absolute or inline images', () => {
    expect(isRenderableImage('https://example.com/a.jpg')).toBe(true);
    expect(isRenderableImage('data:image/png;base64,AAAA')).toBe(true);
    expect(isRenderableImage('/assets/blog/a.jpg')).toBe(false);
    expect(isRenderableImage(null)).toBe(false);
  });
});
