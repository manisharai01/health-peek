// Pure helpers (no react-native imports) so they can be unit tested.

const STATUS_MESSAGES = {
  400: 'The request could not be processed.',
  401: 'Your session expired. Please sign in again.',
  403: "You don't have permission to do that.",
  404: 'Not found.',
  408: 'The server took too long to respond. Please try again.',
  409: 'That action conflicts with the current state. Please refresh and try again.',
  413: 'That is too large to upload.',
  422: 'Some of the information you entered is invalid.',
  429: 'Too many requests. Please wait a moment and try again.',
  502: 'The server is temporarily unavailable. Please try again in a few seconds.',
  503: 'This service is temporarily unavailable. Please try again later.',
  504: 'The server took too long to respond. Please try again in a few seconds.',
};

export function messageForStatus(status) {
  if (STATUS_MESSAGES[status]) return STATUS_MESSAGES[status];
  if (status >= 500) return 'Something went wrong on our side. Please try again.';
  return `Request failed (HTTP ${status}).`;
}

const humanizeField = (loc) => {
  if (!Array.isArray(loc)) return '';
  const parts = loc.filter(p => p !== 'body' && p !== 'query' && p !== 'path' && typeof p !== 'number');
  if (parts.length === 0) return '';
  const field = String(parts[parts.length - 1]).replace(/_/g, ' ');
  return field.charAt(0).toUpperCase() + field.slice(1);
};

/**
 * Turn a FastAPI error body into a readable sentence.
 * Handles `{detail: "text"}`, 422 `{detail: [{loc, msg}]}`, `{message}` and plain text.
 */
export function formatErrorDetail(data, status) {
  const detail = data?.detail ?? data?.message ?? data?.error;
  if (typeof detail === 'string' && detail.trim()) return detail.trim();
  if (Array.isArray(detail)) {
    const msgs = detail
      .map((d) => {
        if (typeof d === 'string') return d;
        const msg = (d?.msg || '').replace(/^Value error, /, '');
        const field = humanizeField(d?.loc);
        if (!msg) return field;
        return field ? `${field}: ${msg}` : msg;
      })
      .filter(Boolean);
    if (msgs.length) return msgs.join('\n');
  }
  if (detail && typeof detail === 'object' && typeof detail.message === 'string') {
    return detail.message;
  }
  return messageForStatus(status);
}

/** "YYYY-MM-DD" → Date at local midnight (new Date("YYYY-MM-DD") would be UTC midnight). */
export function parseLocalDate(value) {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  if (!match) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

export function formatBytes(bytes) {
  if (bytes == null || Number.isNaN(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatNumber(n) {
  const num = Number(n) || 0;
  return num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function capitalize(text) {
  if (!text) return '';
  const s = String(text).replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Minutes → "12 min" / "3.5 hrs" / "1.2 days". */
export function formatDuration(minutes) {
  if (minutes == null || Number.isNaN(minutes)) return 'N/A';
  if (minutes < 1) return '< 1 min';
  if (minutes < 60) return `${Math.round(minutes)} min`;
  if (minutes < 1440) return `${(minutes / 60).toFixed(1)} hrs`;
  return `${(minutes / 1440).toFixed(1)} days`;
}

/** Only absolute (http/https) or inline (data:image) images can be shown on the device. */
export function isRenderableImage(uri) {
  return typeof uri === 'string' && /^(https?:|data:image\/)/i.test(uri);
}
