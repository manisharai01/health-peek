import AsyncStorage from '@react-native-async-storage/async-storage';
import api from './api';
import { CONFIG } from '../config';

const normalizeEmail = (email) => String(email || '').trim().toLowerCase();

// Device tokens from earlier sign-ins on this phone (one per account, newest first). They are kept after
// signing out: with one, wrong passwords typed elsewhere can't lock this phone out of the account.
const MAX_DEVICE_TOKENS = 5;

export async function readDeviceTokens() {
  try {
    const tokens = JSON.parse((await AsyncStorage.getItem(CONFIG.DEVICE_TOKENS_KEY)) || '[]');
    return Array.isArray(tokens) ? tokens.filter((t) => typeof t === 'string' && t).slice(0, MAX_DEVICE_TOKENS) : [];
  } catch {
    return [];
  }
}

async function rememberDeviceToken(token) {
  if (typeof token !== 'string' || !token) return;
  try {
    const tokens = [token, ...(await readDeviceTokens()).filter((t) => t !== token)].slice(0, MAX_DEVICE_TOKENS);
    await AsyncStorage.setItem(CONFIG.DEVICE_TOKENS_KEY, JSON.stringify(tokens));
  } catch {
    // storage unavailable: sign-in still works, just without the protection
  }
}

const authService = {
  async login(email, password) {
    const data = await api.post('/auth/login', {
      email: normalizeEmail(email),
      password,
      device_tokens: await readDeviceTokens(),
    });
    await rememberDeviceToken(data?.device_token);
    await this.setAuth(data.access_token, data.user);
    return data;
  },

  async register(email, password, full_name) {
    const data = await api.post('/auth/register', {
      email: normalizeEmail(email),
      password,
      full_name: (full_name || '').trim(),
    });
    await rememberDeviceToken(data?.device_token);
    await this.setAuth(data.access_token, data.user);
    return data;
  },

  async logout() {
    try {
      // Stateless JWT: the server call is best-effort and must never trigger the
      // "session expired" handler.
      await api.post('/auth/logout', undefined, { skipAuthHandling: true, timeout: 5000 });
    } catch {
      // Ignore server errors on logout
    }
    await this.clearAuth();
  },

  async getCurrentUser(options = {}) {
    return api.get('/auth/me', {}, options);
  },

  async validateToken() {
    return api.get('/auth/validate-token');
  },

  async updateProfile(data) {
    return api.put('/auth/profile', data);
  },

  async updateProfileImage(base64Image) {
    return api.post('/auth/profile-image', { profile_image: base64Image }, { timeout: CONFIG.UPLOAD_TIMEOUT });
  },

  /** Permanently delete the account and everything stored for it; the password confirms it's the owner. */
  async deleteAccount(password) {
    const data = await api.request('/auth/account', { method: 'DELETE', body: JSON.stringify({ password }) });
    await this.clearAuth();
    return data;
  },

  // Local storage helpers
  async setAuth(token, user) {
    await AsyncStorage.setItem(CONFIG.TOKEN_KEY, token);
    await AsyncStorage.setItem(CONFIG.USER_KEY, JSON.stringify(user || {}));
  },

  async saveUser(user) {
    try {
      await AsyncStorage.setItem(CONFIG.USER_KEY, JSON.stringify(user || {}));
    } catch {
      // non-fatal: the in-memory user is still updated
    }
  },

  async getToken() {
    return AsyncStorage.getItem(CONFIG.TOKEN_KEY);
  },

  async getUser() {
    const user = await AsyncStorage.getItem(CONFIG.USER_KEY);
    if (!user) return null;
    try {
      return JSON.parse(user);
    } catch {
      return null;
    }
  },

  async isAuthenticated() {
    const token = await this.getToken();
    return !!token;
  },

  async clearAuth() {
    await AsyncStorage.multiRemove([CONFIG.TOKEN_KEY, CONFIG.USER_KEY]);
  },
};

export default authService;
