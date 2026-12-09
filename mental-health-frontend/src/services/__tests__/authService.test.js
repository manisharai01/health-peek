import { authService, getTokenExpiry, normalizeUser, readDeviceTokens } from '../authService';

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

describe('device tokens', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    localStorage.clear();
  });

  const respond = (body) =>
    jest.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    );

  it('sends the tokens from earlier sign-ins and keeps the new one first', async () => {
    localStorage.setItem('deviceTokens', JSON.stringify(['old-a', 'old-b']));
    const fetchSpy = respond({ access_token: 'acc', user: { id: '1' }, device_token: 'new-c' });

    await authService.login(' Asha@Example.com ', 'pw');

    expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toEqual({
      email: 'Asha@Example.com',
      password: 'pw',
      device_tokens: ['old-a', 'old-b'],
    });
    expect(JSON.parse(localStorage.getItem('deviceTokens'))).toEqual(['new-c', 'old-a', 'old-b']);
  });

  it('keeps at most five, without repeats, and survives signing out', async () => {
    localStorage.setItem('deviceTokens', JSON.stringify(['t1', 't2', 't3', 't4', 't5']));
    respond({ access_token: 'acc', user: { id: '1' }, device_token: 't3' });
    await authService.login('a@b.co', 'pw');
    expect(JSON.parse(localStorage.getItem('deviceTokens'))).toEqual(['t3', 't1', 't2', 't4', 't5']);

    respond({ access_token: 'acc', user: { id: '2' }, device_token: 't6' });
    await authService.register('new@b.co', 'pw', 'New');
    expect(JSON.parse(localStorage.getItem('deviceTokens'))).toEqual(['t6', 't3', 't1', 't2', 't4']);

    authService.clearAuth();
    expect(readDeviceTokens()).toEqual(['t6', 't3', 't1', 't2', 't4']);
  });

  it('ignores a damaged list and older servers that send no token', async () => {
    localStorage.setItem('deviceTokens', '{not json');
    const fetchSpy = respond({ access_token: 'acc', user: { id: '1' } });
    await authService.login('a@b.co', 'pw');
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body).device_tokens).toEqual([]);
    expect(localStorage.getItem('deviceTokens')).toBe('{not json');
  });
});
