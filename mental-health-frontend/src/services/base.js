const API_BASE_URL = (process.env.REACT_APP_API_URL || 'http://localhost:8000').replace(/\/+$/, '');

export const DEFAULT_TIMEOUT_MS = 60 * 1000;
export const UPLOAD_TIMEOUT_MS = 3 * 60 * 1000;
export const AUTH_EXPIRED_EVENT = 'auth:expired';

export const NETWORK_ERROR_MESSAGE =
  "Can't reach the server. It may be waking up — please retry in a few seconds.";
export const SESSION_EXPIRED_MESSAGE = 'Your session expired. Please sign in again.';
const TIMEOUT_MESSAGE = 'The server took too long to respond. Please try again.';

/** Error thrown by every API call; `message` is always safe to show to the user. */
export class ApiError extends Error {
  constructor(message, { status = 0, detail = null, isNetworkError = false, isTimeout = false } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
    this.isNetworkError = isNetworkError;
    this.isTimeout = isTimeout;
  }

  /** Network failures, timeouts and 5xx responses are worth retrying; 4xx are not. */
  get isTransient() {
    return this.isNetworkError || this.isTimeout || this.status >= 500;
  }
}

const humanizeField = (field) =>
  field
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

/** Turn a FastAPI `detail` (string, 422 array or object) into one readable sentence. */
export const formatErrorDetail = (detail) => {
  if (detail === null || detail === undefined || detail === '') return '';
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        if (typeof item === 'string') return item;
        if (!item || typeof item !== 'object') return String(item);
        const loc = Array.isArray(item.loc)
          ? item.loc.filter((part) => !['body', 'query', 'path'].includes(part) && typeof part === 'string')
          : [];
        const msg = String(item.msg || '').replace(/^Value error,\s*/i, '');
        return loc.length ? `${humanizeField(loc[loc.length - 1])}: ${msg}` : msg;
      })
      .filter(Boolean)
      .join('; ');
  }
  if (typeof detail === 'object') {
    return formatErrorDetail(detail.detail || detail.message || detail.error || '');
  }
  return String(detail);
};

const statusFallbackMessage = (status) => {
  if (status === 400) return 'The request could not be processed. Please check your input.';
  if (status === 401) return SESSION_EXPIRED_MESSAGE;
  if (status === 403) return "You don't have permission to do that.";
  if (status === 404) return 'The requested item was not found.';
  if (status === 413) return 'That is too large to upload.';
  if (status === 422) return 'Some of the information provided is not valid.';
  if (status === 429) return 'Too many requests. Please wait a moment and try again.';
  if (status === 502 || status === 503 || status === 504) {
    return 'The server is waking up or busy — please retry in a few seconds.';
  }
  if (status >= 500) return 'The server had a problem. Please try again in a moment.';
  return `Request failed (HTTP ${status}).`;
};

const getToken = () => {
  try {
    return localStorage.getItem('authToken');
  } catch {
    return null;
  }
};

/** Clear the stored session and tell the app (AuthContext) that it expired. */
export const notifySessionExpired = () => {
  try {
    localStorage.removeItem('authToken');
    localStorage.removeItem('user');
  } catch {
    /* storage unavailable */
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT));
  }
};

const parseBody = async (response) => {
  if (response.status === 204) return null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }
  try {
    return await response.text();
  } catch {
    return null;
  }
};

const buildError = (response, body, { hadToken, skipAuthExpiry }) => {
  const status = response.status;
  const detail = body && typeof body === 'object' ? body.detail ?? body.message ?? null : body;
  let message = formatErrorDetail(detail);

  // HTML error pages (proxies, cold starts) are not useful to show
  if (typeof detail === 'string' && /<\s*html|<!doctype/i.test(detail)) message = '';

  if (status === 401 && hadToken && !skipAuthExpiry) {
    notifySessionExpired();
    message = SESSION_EXPIRED_MESSAGE;
  }
  if (status >= 500 && (!message || /internal server error|unexpected error/i.test(message))) {
    message = statusFallbackMessage(status);
  }
  return new ApiError(message || statusFallbackMessage(status), { status, detail });
};

/** Pull a filename out of a Content-Disposition header (null when absent). */
export const filenameFromDisposition = (header) => {
  if (!header) return null;
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;\n]+)/i.exec(header);
  if (star && star[1]) {
    try {
      return decodeURIComponent(star[1].trim().replace(/['"]/g, ''));
    } catch {
      /* fall through */
    }
  }
  const plain = /filename\s*=\s*("?)([^";\n]+)\1/i.exec(header);
  return plain && plain[2] ? plain[2].trim() : null;
};

/** Save a Blob as a file; the object URL is revoked later so slow browsers can finish the download. */
export const saveBlob = (blob, filename) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 30 * 1000);
};

export class ApiService {
  constructor() {
    this.baseURL = API_BASE_URL;
  }

  getToken() {
    return getToken();
  }

  /**
   * Low-level fetch with auth header, timeout and readable errors.
   * Extra options: `timeout` (ms), `skipAuthExpiry` (a 401 is not a session expiry, e.g. login),
   * `raw` (return the Response instead of the parsed body).
   */
  async request(endpoint, options = {}) {
    const {
      headers: customHeaders = {},
      timeout = DEFAULT_TIMEOUT_MS,
      skipAuthExpiry = false,
      raw = false,
      ...fetchOptions
    } = options;

    const url = /^https?:\/\//i.test(endpoint) ? endpoint : `${this.baseURL}${endpoint}`;
    const isFormData = typeof FormData !== 'undefined' && fetchOptions.body instanceof FormData;

    const headers = { Accept: 'application/json' };
    if (fetchOptions.body !== undefined && !isFormData) {
      headers['Content-Type'] = 'application/json';
    }
    Object.assign(headers, customHeaders);

    const token = this.getToken();
    if (token) headers.Authorization = `Bearer ${token}`;

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timedOut = false;
    const timer = controller
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeout)
      : null;

    let response;
    try {
      response = await fetch(url, {
        ...fetchOptions,
        headers,
        signal: controller ? controller.signal : undefined,
      });
    } catch (error) {
      if (timedOut) {
        throw new ApiError(TIMEOUT_MESSAGE, { isTimeout: true });
      }
      throw new ApiError(NETWORK_ERROR_MESSAGE, { isNetworkError: true, detail: error?.message });
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (!response.ok) {
      const body = await parseBody(response);
      throw buildError(response, body, { hadToken: !!token, skipAuthExpiry });
    }

    if (raw) return response;
    return parseBody(response);
  }

  /** Download a binary response (e.g. a PDF) and save it; returns the filename used. */
  async download(endpoint, fallbackFilename, options = {}) {
    const response = await this.request(endpoint, {
      timeout: UPLOAD_TIMEOUT_MS,
      ...options,
      headers: { Accept: '*/*', ...(options.headers || {}) },
      raw: true,
    });
    const blob = await response.blob();
    if (!blob || blob.size === 0) {
      throw new ApiError('The server returned an empty file. Please try again.');
    }
    const filename = filenameFromDisposition(response.headers.get('content-disposition')) || fallbackFilename;
    saveBlob(blob, filename);
    return { success: true, filename };
  }

  async get(endpoint, params = {}, options = {}) {
    const query = new URLSearchParams();
    Object.entries(params || {}).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') query.append(key, String(value));
    });
    const queryString = query.toString();
    const url = queryString ? `${endpoint}${endpoint.includes('?') ? '&' : '?'}${queryString}` : endpoint;
    return this.request(url, options);
  }

  async post(endpoint, data, options = {}) {
    return this.request(endpoint, {
      method: 'POST',
      body: data instanceof FormData ? data : JSON.stringify(data ?? {}),
      ...options,
    });
  }

  async put(endpoint, data, options = {}) {
    return this.request(endpoint, {
      method: 'PUT',
      body: data instanceof FormData ? data : JSON.stringify(data ?? {}),
      ...options,
    });
  }

  async delete(endpoint, options = {}) {
    return this.request(endpoint, { method: 'DELETE', ...options });
  }

  async healthCheck() {
    return this.request('/health');
  }
}

/** The user's UTC offset in minutes as JS reports it (IST = -330); the backend groups days with it. */
export const getTzOffset = () => new Date().getTimezoneOffset();
