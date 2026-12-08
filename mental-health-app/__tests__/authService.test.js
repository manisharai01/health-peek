import AsyncStorage from '@react-native-async-storage/async-storage';
import authService from '../src/services/authService';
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
