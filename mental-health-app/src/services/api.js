import AsyncStorage from '@react-native-async-storage/async-storage';
import { CONFIG } from '../config';
import { formatErrorDetail, messageForStatus } from '../utils/format';

export const NETWORK_ERROR_MESSAGE =
  "Can't reach the server. It may be waking up — please retry in a few seconds.";
export const TIMEOUT_ERROR_MESSAGE =
  'The server is taking too long to respond (it may be waking up). Please try again in a few seconds.';
export const SESSION_EXPIRED_MESSAGE = 'Your session expired. Please sign in again.';

/** Error thrown by every API call. `code` is set for special cases. */
export class ApiError extends Error {
  constructor(message, { status = 0, code = null, data = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code; // 'UNAUTHORIZED' | 'NETWORK' | 'TIMEOUT' | 'RATE_LIMITED' | null
    this.data = data;
  }
}

// A 401 from these endpoints means "wrong credentials", not "session expired".
const CREDENTIAL_ENDPOINTS = ['/auth/login', '/auth/register'];

let unauthorizedHandler = null;
let unauthorizedInFlight = false;

/** AuthContext registers a callback that logs the user out when the session expires. */
export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = handler;
}

export async function notifyUnauthorized() {
  try {
    await AsyncStorage.multiRemove([CONFIG.TOKEN_KEY, CONFIG.USER_KEY]);
  } catch {
    // storage errors must not mask the logout
  }
  if (!unauthorizedHandler || unauthorizedInFlight) return;
  unauthorizedInFlight = true;
  try {
    await unauthorizedHandler();
  } finally {
    // several requests usually fail together; only react once
    setTimeout(() => { unauthorizedInFlight = false; }, 2000);
  }
}

const buildQuery = (params = {}) => Object.entries(params)
  .filter(([, v]) => v !== undefined && v !== null && v !== '')
  .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
  .join('&');

async function parseBody(response) {
  if (response.status === 204) return null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.length > 300 ? `${text.slice(0, 300)}…` : text };
  }
}

class ApiService {
  constructor() {
    this.baseURL = CONFIG.API_URL;
  }

  async getToken() {
    try {
      return await AsyncStorage.getItem(CONFIG.TOKEN_KEY);
    } catch {
      return null;
    }
  }

  /**
   * @param {string} endpoint  path starting with "/"
   * @param {object} options   fetch options plus { timeout, skipAuthHandling }
   */
  async request(endpoint, options = {}) {
    const { timeout, skipAuthHandling, headers: extraHeaders, ...fetchOptions } = options;
    const token = await this.getToken();
    const path = endpoint.split('?')[0];
    const isCredentialCall = CREDENTIAL_ENDPOINTS.includes(path);

    const headers = { Accept: 'application/json', ...(extraHeaders || {}) };
    if (token && !isCredentialCall) {
      headers.Authorization = `Bearer ${token}`;
    }
    const isFormData = typeof FormData !== 'undefined' && fetchOptions.body instanceof FormData;
    if (fetchOptions.body !== undefined && !isFormData && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const timeoutMs = timeout || (isCredentialCall ? CONFIG.AUTH_TIMEOUT : CONFIG.REQUEST_TIMEOUT);
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (controller) controller.abort();
    }, timeoutMs);

    let response;
    let data;
    try {
      response = await fetch(`${this.baseURL}${endpoint}`, {
        ...fetchOptions,
        headers,
        signal: controller ? controller.signal : undefined,
      });
      data = await parseBody(response);
    } catch (error) {
      if (timedOut) {
        throw new ApiError(TIMEOUT_ERROR_MESSAGE, { code: 'TIMEOUT' });
      }
      throw new ApiError(NETWORK_ERROR_MESSAGE, { code: 'NETWORK', data: { cause: error?.message } });
    } finally {
      clearTimeout(timer);
    }

    if (response.ok) return data;

    const status = response.status;
    if (status === 401 && !isCredentialCall) {
      if (!skipAuthHandling) await notifyUnauthorized();
      throw new ApiError(SESSION_EXPIRED_MESSAGE, { status, code: 'UNAUTHORIZED', data });
    }

    let message = formatErrorDetail(data, status);
    if (status === 413 && message === messageForStatus(413)) {
      message = 'That is too large to upload. Try a smaller file.';
    }
    throw new ApiError(message, {
      status,
      code: status === 429 ? 'RATE_LIMITED' : null,
      data,
    });
  }

  get(endpoint, params = {}, options = {}) {
    const query = buildQuery(params);
    const url = query ? `${endpoint}?${query}` : endpoint;
    return this.request(url, { ...options, method: 'GET' });
  }

  post(endpoint, body, options = {}) {
    const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
    return this.request(endpoint, {
      ...options,
      method: 'POST',
      body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
    });
  }

  put(endpoint, body, options = {}) {
    const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
    return this.request(endpoint, {
      ...options,
      method: 'PUT',
      body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
    });
  }

  delete(endpoint, params = {}, options = {}) {
    const query = buildQuery(params);
    const url = query ? `${endpoint}?${query}` : endpoint;
    return this.request(url, { ...options, method: 'DELETE' });
  }
}

/** True when the error is a session expiry already handled globally (don't show it again). */
export const isUnauthorizedError = (error) => error?.code === 'UNAUTHORIZED' || error?.message === 'UNAUTHORIZED';

export default new ApiService();
