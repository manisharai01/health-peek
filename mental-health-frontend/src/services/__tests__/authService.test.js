import { authService, getTokenExpiry, normalizeUser } from '../authService';

const encode = (obj) => btoa(JSON.stringify(obj)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const makeToken = (payload) => `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.signature`;

describe('getTokenExpiry', () => {
  it('reads the exp claim in milliseconds', () => {
    expect(getTokenExpiry(makeToken({ sub: 'u1', exp: 1700000000 }))).toBe(1700000000 * 1000);
  });

  it('returns null for malformed tokens', () => {
    expect(getTokenExpiry('not-a-jwt')).toBeNull();
    expect(getTokenExpiry(makeToken({ sub: 'u1' }))).toBeNull();
    expect(getTokenExpiry(null)).toBeNull();
  });
});

describe('normalizeUser', () => {
  it('maps the backend user to the shape the UI uses', () => {
    expect(normalizeUser({ id: '1', email: 'a@b.co', full_name: 'Asha', profile_image: null, is_admin: 0 })).toEqual({
      id: '1',
      email: 'a@b.co',
      full_name: 'Asha',
      name: 'Asha',
      profile_image: null,
      is_admin: false,
    });
    expect(normalizeUser(null)).toBeNull();
  });
});

describe('deleteAccount', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    localStorage.clear();
  });

  const respond = (status, body) =>
    jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    );

  it('sends the password with an authenticated DELETE /auth/account', async () => {
    localStorage.setItem('authToken', 'tok');
    const fetchSpy = respond(200, { success: true });

    await expect(authService.deleteAccount('s3cret pass')).resolves.toEqual({ success: true });

    const [url, options] = fetchSpy.mock.calls[0];
    expect(url).toMatch(/\/auth\/account$/);
    expect(options.method).toBe('DELETE');
    expect(JSON.parse(options.body)).toEqual({ password: 's3cret pass' });
    expect(options.headers.Authorization).toBe('Bearer tok');
  });

  it("surfaces the server's message when the password is wrong", async () => {
    localStorage.setItem('authToken', 'tok');
    respond(403, { detail: "That password isn't right." });

    await expect(authService.deleteAccount('nope')).rejects.toMatchObject({
      status: 403,
      message: "That password isn't right.",
    });
    expect(localStorage.getItem('authToken')).toBe('tok');
  });
});
