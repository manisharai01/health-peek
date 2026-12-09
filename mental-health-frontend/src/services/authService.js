import { ApiService } from './base';

const TOKEN_KEY = 'authToken';
const USER_KEY = 'user';
// Device tokens from earlier sign-ins on this browser (one per account, newest first). They are kept
// after signing out: with one, wrong passwords typed elsewhere can't lock this browser out of the account.
const DEVICE_TOKENS_KEY = 'deviceTokens';
const MAX_DEVICE_TOKENS = 5;

export const readDeviceTokens = () => {
  try {
    const tokens = JSON.parse(localStorage.getItem(DEVICE_TOKENS_KEY) || '[]');
    return Array.isArray(tokens) ? tokens.filter((t) => typeof t === 'string' && t).slice(0, MAX_DEVICE_TOKENS) : [];
  } catch {
    return [];
  }
};

export const rememberDeviceToken = (token) => {
  if (typeof token !== 'string' || !token) return;
  const tokens = [token, ...readDeviceTokens().filter((t) => t !== token)].slice(0, MAX_DEVICE_TOKENS);
  try {
    localStorage.setItem(DEVICE_TOKENS_KEY, JSON.stringify(tokens));
  } catch {
    /* storage unavailable: sign-in still works, just without the protection */
  }
};

/** Normalise the backend user object; `name` is kept for older UI code. */
export const normalizeUser = (raw) => {
  if (!raw) return null;
  return {
    id: raw.id,
    email: raw.email,
    full_name: raw.full_name || raw.name || '',
    name: raw.full_name || raw.name || '',
    profile_image: raw.profile_image || null,
    is_admin: !!raw.is_admin,
  };
};

/** Decode a JWT's `exp` claim; returns the expiry time in ms, or null when it can't be read. */
export const getTokenExpiry = (token) => {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
};

export class AuthService extends ApiService {
  async login(email, password) {
    const data = await this.request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: email.trim(), password, device_tokens: readDeviceTokens() }),
      skipAuthExpiry: true,
    });
    rememberDeviceToken(data?.device_token);
    return data;
  }

  async register(email, password, fullName = null) {
    const data = await this.request('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: email.trim(),
        password,
        full_name: fullName ? fullName.trim() : null,
      }),
      skipAuthExpiry: true,
    });
    rememberDeviceToken(data?.device_token);
    return data;
  }

  /** Best-effort server logout; local state is always cleared. */
  async logout() {
    try {
      if (this.getAuthToken()) {
        await this.request('/auth/logout', { method: 'POST', skipAuthExpiry: true, timeout: 8000 });
      }
    } catch {
      /* the token is discarded locally either way */
    } finally {
      this.clearAuth();
    }
    return { success: true };
  }

  async getCurrentUser() {
    return this.request('/auth/me');
  }

  async validateToken() {
    return this.request('/auth/validate-token');
  }

  async updateProfile(profileData) {
    return this.request('/auth/profile', {
      method: 'PUT',
      body: JSON.stringify(profileData),
    });
  }

  async updateProfileImage(profileImage) {
    return this.request('/auth/profile-image', {
      method: 'POST',
      body: JSON.stringify({ profile_image: profileImage }),
    });
  }

  /** Permanently delete the account and everything stored for it; the password confirms it's the owner. */
  async deleteAccount(password) {
    return this.request('/auth/account', {
      method: 'DELETE',
      body: JSON.stringify({ password }),
    });
  }

  // ── Local session storage ───────────────────────────────────────────────
  setAuthToken(token) {
    try {
      localStorage.setItem(TOKEN_KEY, token);
    } catch {
      /* storage unavailable */
    }
  }

  getAuthToken() {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  }

  isAuthenticated() {
    return !!this.getAuthToken();
  }

  /** Persist the user; if storage is full (large profile image) keep it without the image. */
  setUser(user) {
    try {
      localStorage.setItem(USER_KEY, JSON.stringify(user));
    } catch {
      try {
        localStorage.setItem(USER_KEY, JSON.stringify({ ...user, profile_image: null }));
      } catch {
        /* storage unavailable */
      }
    }
  }

  getUser() {
    try {
      const userData = localStorage.getItem(USER_KEY);
      return userData ? JSON.parse(userData) : null;
    } catch {
      return null;
    }
  }

  clearAuth() {
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
    } catch {
      /* storage unavailable */
    }
  }
}

export const authService = new AuthService();
