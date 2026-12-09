import AsyncStorage from '@react-native-async-storage/async-storage';
import authService, { readDeviceTokens } from '../src/services/authService';
import { setUnauthorizedHandler } from '../src/services/api';
import { CONFIG } from '../src/config';

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => 'application/json' },
  json: () => Promise.resolve(body),
  text: () => Promise.resolve(JSON.stringify(body)),
});

describe('authService.deleteAccount', () => {
  let handler;

  beforeEach(async () => {
    handler = jest.fn();
    setUnauthorizedHandler(handler);
    global.fetch = jest.fn();
    await AsyncStorage.setItem(CONFIG.TOKEN_KEY, 'token-123');
    await AsyncStorage.setItem(CONFIG.USER_KEY, JSON.stringify({ email: 'a@b.co' }));
  });

  it('sends the password with an authenticated DELETE and then forgets the session', async () => {
    global.fetch.mockResolvedValue(jsonResponse(200, { success: true }));

    await expect(authService.deleteAccount('s3cret pass')).resolves.toEqual({ success: true });

    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toBe(`${CONFIG.API_URL}/auth/account`);
    expect(options.method).toBe('DELETE');
    expect(options.headers.Authorization).toBe('Bearer token-123');
    expect(options.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(options.body)).toEqual({ password: 's3cret pass' });
    expect(await AsyncStorage.getItem(CONFIG.TOKEN_KEY)).toBeNull();
    expect(await AsyncStorage.getItem(CONFIG.USER_KEY)).toBeNull();
  });

  it('keeps the session and shows the server message when the password is wrong', async () => {
    global.fetch.mockResolvedValue(jsonResponse(403, { detail: "That password isn't right." }));

    await expect(authService.deleteAccount('nope')).rejects.toMatchObject({
      status: 403,
      message: "That password isn't right.",
    });
    expect(await AsyncStorage.getItem(CONFIG.TOKEN_KEY)).toBe('token-123');
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('device tokens', () => {
  beforeEach(async () => {
    global.fetch = jest.fn();
    await AsyncStorage.clear();
  });

  it('sends the tokens from earlier sign-ins and keeps the new one first', async () => {
    await AsyncStorage.setItem(CONFIG.DEVICE_TOKENS_KEY, JSON.stringify(['old-a', 'old-b']));
    global.fetch.mockResolvedValue(jsonResponse(200, { access_token: 'acc', user: { id: '1' }, device_token: 'new-c' }));

    await authService.login(' Asha@Example.com ', 'pw');

    expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual({
      email: 'asha@example.com',
      password: 'pw',
      device_tokens: ['old-a', 'old-b'],
    });
    expect(JSON.parse(await AsyncStorage.getItem(CONFIG.DEVICE_TOKENS_KEY))).toEqual(['new-c', 'old-a', 'old-b']);
  });

  it('keeps at most five, without repeats, and keeps them after signing out', async () => {
    await AsyncStorage.setItem(CONFIG.DEVICE_TOKENS_KEY, JSON.stringify(['t1', 't2', 't3', 't4', 't5']));
    global.fetch.mockResolvedValue(jsonResponse(200, { access_token: 'acc', user: { id: '1' }, device_token: 't3' }));
    await authService.login('a@b.co', 'pw');
    expect(await readDeviceTokens()).toEqual(['t3', 't1', 't2', 't4', 't5']);

    global.fetch.mockResolvedValue(jsonResponse(200, { access_token: 'acc', user: { id: '2' }, device_token: 't6' }));
    await authService.register('new@b.co', 'pw', 'New');
    expect(await readDeviceTokens()).toEqual(['t6', 't3', 't1', 't2', 't4']);

    global.fetch.mockResolvedValue(jsonResponse(200, { message: 'ok' }));
    await authService.logout();
    expect(await AsyncStorage.getItem(CONFIG.TOKEN_KEY)).toBeNull();
    expect(await readDeviceTokens()).toEqual(['t6', 't3', 't1', 't2', 't4']);
  });

  it('ignores a damaged list and older servers that send no token', async () => {
    await AsyncStorage.setItem(CONFIG.DEVICE_TOKENS_KEY, '{not json');
    global.fetch.mockResolvedValue(jsonResponse(200, { access_token: 'acc', user: { id: '1' } }));
    await authService.login('a@b.co', 'pw');
    expect(JSON.parse(global.fetch.mock.calls[0][1].body).device_tokens).toEqual([]);
    expect(await AsyncStorage.getItem(CONFIG.DEVICE_TOKENS_KEY)).toBe('{not json');
  });
});
