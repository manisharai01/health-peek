import { ApiError, formatErrorDetail, filenameFromDisposition } from '../base';

describe('formatErrorDetail', () => {
  it('passes plain strings through', () => {
    expect(formatErrorDetail('Incorrect email or password')).toBe('Incorrect email or password');
  });

  it('turns FastAPI 422 arrays into one readable sentence', () => {
    const detail = [
      { loc: ['body', 'password'], msg: 'String should have at least 6 characters', type: 'string_too_short' },
      { loc: ['body', 'email'], msg: 'Value error, not a valid email', type: 'value_error' },
    ];
    expect(formatErrorDetail(detail)).toBe(
      'Password: String should have at least 6 characters; Email: not a valid email'
    );
  });

  it('never returns [object Object]', () => {
    expect(formatErrorDetail({ detail: 'Nested message' })).toBe('Nested message');
    expect(formatErrorDetail({})).toBe('');
    expect(formatErrorDetail(null)).toBe('');
  });
});

describe('filenameFromDisposition', () => {
  it('reads quoted and RFC 5987 filenames', () => {
    expect(filenameFromDisposition('attachment; filename="report.pdf"')).toBe('report.pdf');
    expect(filenameFromDisposition("attachment; filename*=UTF-8''My%20Report.pdf")).toBe('My Report.pdf');
  });

  it('returns null when there is no filename', () => {
    expect(filenameFromDisposition(null)).toBeNull();
    expect(filenameFromDisposition('inline')).toBeNull();
  });
});

describe('ApiError', () => {
  it('treats network errors, timeouts and 5xx as transient, 4xx as final', () => {
    expect(new ApiError('x', { isNetworkError: true }).isTransient).toBe(true);
    expect(new ApiError('x', { isTimeout: true }).isTransient).toBe(true);
    expect(new ApiError('x', { status: 503 }).isTransient).toBe(true);
    expect(new ApiError('x', { status: 400 }).isTransient).toBe(false);
    expect(new ApiError('x', { status: 429 }).isTransient).toBe(false);
  });
});
