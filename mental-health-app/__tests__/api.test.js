import AsyncStorage from '@react-native-async-storage/async-storage';
import api, {
  setUnauthorizedHandler,
  NETWORK_ERROR_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  isUnauthorizedError,
} from '../src/services/api';
import { CONFIG } from '../src/config';

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => 'application/json' },
  json: () => Promise.resolve(body),
  text: () => Promise.resolve(JSON.stringify(body)),
});

describe('ApiService', () => {
  let handler;

  beforeEach(async () => {
    handler = jest.fn();
    setUnauthorizedHandler(handler);
    global.fetch = jest.fn();
    await AsyncStorage.setItem(CONFIG.TOKEN_KEY, 'token-123');
  });

  it('sends the bearer token and JSON body', async () => {
    global.fetch.mockResolvedValue(jsonResponse(200, { ok: true }));
    await expect(api.post('/analysis/analyze', { message: 'hi' })).resolves.toEqual({ ok: true });
    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toBe(`${CONFIG.API_URL}/analysis/analyze`);
    expect(options.headers.Authorization).toBe('Bearer token-123');
    expect(options.headers['Content-Type']).toBe('application/json');
    expect(options.body).toBe(JSON.stringify({ message: 'hi' }));
  });

  it('shows the server message for wrong credentials without logging out', async () => {
    global.fetch.mockResolvedValue(jsonResponse(401, { detail: 'Incorrect email or password' }));
    await expect(api.post('/auth/login', { email: 'a@b.co', password: 'x' }))
      .rejects.toMatchObject({ message: 'Incorrect email or password', status: 401 });
    expect(global.fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
    expect(handler).not.toHaveBeenCalled();
  });

  it('treats any other 401 as an expired session', async () => {
    global.fetch.mockResolvedValue(jsonResponse(401, { detail: 'Could not validate credentials' }));
    const error = await api.get('/dashboard/stats').catch((e) => e);
    expect(error.message).toBe(SESSION_EXPIRED_MESSAGE);
    expect(isUnauthorizedError(error)).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(CONFIG.TOKEN_KEY)).toBeNull();
  });

  it('turns validation errors into readable text', async () => {
    global.fetch.mockResolvedValue(jsonResponse(422, {
      detail: [{ loc: ['body', 'message'], msg: 'Field required', type: 'missing' }],
    }));
    await expect(api.post('/analysis/analyze', {})).rejects.toMatchObject({ message: 'Message: Field required', status: 422 });
  });

  it('marks rate limiting', async () => {
    global.fetch.mockResolvedValue(jsonResponse(429, { detail: 'Too many requests, slow down.' }));
    await expect(api.post('/api/companion/chat', { message: 'hi' }))
      .rejects.toMatchObject({ code: 'RATE_LIMITED', message: 'Too many requests, slow down.' });
  });

  it('explains network failures', async () => {
    global.fetch.mockRejectedValue(new TypeError('Network request failed'));
    await expect(api.get('/auth/me')).rejects.toMatchObject({ code: 'NETWORK', message: NETWORK_ERROR_MESSAGE });
  });
});
