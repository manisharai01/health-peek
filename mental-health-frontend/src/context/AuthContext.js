import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { authService, normalizeUser, getTokenExpiry } from '../services/authService';
import { AUTH_EXPIRED_EVENT, SESSION_EXPIRED_MESSAGE } from '../services/base';

const AuthContext = createContext();

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

// setTimeout overflows above ~24.8 days, so long sessions are re-checked periodically
const MAX_TIMER_MS = 2 ** 31 - 1;

export const ACCOUNT_DELETED_MESSAGE = 'Your account and all of its data have been deleted.';

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);
  const [authNotice, setAuthNotice] = useState(null);
  const expiryTimer = useRef(null);

  const clearExpiryTimer = useCallback(() => {
    if (expiryTimer.current) {
      clearTimeout(expiryTimer.current);
      expiryTimer.current = null;
    }
  }, []);

  const endSession = useCallback((notice = null) => {
    clearExpiryTimer();
    authService.clearAuth();
    setUser(null);
    setToken(null);
    setAuthNotice(notice);
  }, [clearExpiryTimer]);

  const scheduleExpiry = useCallback((jwt) => {
    clearExpiryTimer();
    const expiresAt = getTokenExpiry(jwt);
    if (!expiresAt) return;
    const delay = expiresAt - Date.now();
    if (delay <= 0) {
      endSession(SESSION_EXPIRED_MESSAGE);
      return;
    }
    expiryTimer.current = setTimeout(() => {
      if (Date.now() >= expiresAt) {
        endSession(SESSION_EXPIRED_MESSAGE);
      } else {
        scheduleExpiry(jwt);
      }
    }, Math.min(delay, MAX_TIMER_MS));
  }, [endSession, clearExpiryTimer]);

  const startSession = useCallback((jwt, rawUser) => {
    const normalized = normalizeUser(rawUser);
    authService.setAuthToken(jwt);
    authService.setUser(normalized);
    setToken(jwt);
    setUser(normalized);
    setAuthNotice(null);
    scheduleExpiry(jwt);
    return normalized;
  }, [scheduleExpiry]);

  // Restore the saved session on load
  useEffect(() => {
    let cancelled = false;
    const savedToken = authService.getAuthToken();
    const savedUser = authService.getUser();

    if (!savedToken || !savedUser) {
      authService.clearAuth();
      setLoading(false);
      return undefined;
    }

    const expiresAt = getTokenExpiry(savedToken);
    if (expiresAt && expiresAt <= Date.now()) {
      endSession(SESSION_EXPIRED_MESSAGE);
      setLoading(false);
      return undefined;
    }

    setToken(savedToken);
    setUser(normalizeUser(savedUser));
    scheduleExpiry(savedToken);
    setLoading(false);

    // Refresh profile details (profile image, admin flag, name) in the background.
    // A 401 here fires AUTH_EXPIRED_EVENT, which ends the session below.
    authService.getCurrentUser()
      .then((fresh) => {
        if (cancelled || !fresh) return;
        const merged = normalizeUser({ ...savedUser, ...fresh });
        authService.setUser(merged);
        setUser(merged);
      })
      .catch(() => { /* offline or server waking up: keep the cached user */ });

    return () => { cancelled = true; };
  }, [endSession, scheduleExpiry]);

  // Any API call that gets a 401 with a token means the session is over
  useEffect(() => {
    const handleExpired = () => endSession(SESSION_EXPIRED_MESSAGE);
    window.addEventListener(AUTH_EXPIRED_EVENT, handleExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, handleExpired);
  }, [endSession]);

  useEffect(() => () => clearExpiryTimer(), [clearExpiryTimer]);

  const login = useCallback(async (email, password) => {
    const authData = await authService.login(email, password);
    if (!authData?.access_token) {
      throw new Error('Login failed. Please try again.');
    }
    return startSession(authData.access_token, authData.user);
  }, [startSession]);

  const register = useCallback(async (email, password, fullName) => {
    const authData = await authService.register(email, password, fullName);
    if (!authData?.access_token) {
      throw new Error('Registration failed. Please try again.');
    }
    return startSession(authData.access_token, authData.user);
  }, [startSession]);

  const logout = useCallback(async () => {
    await authService.logout();
    endSession(null);
  }, [endSession]);

  /** Delete the account on the server; the sign-in screen then confirms it. Throws if it wasn't deleted. */
  const deleteAccount = useCallback(async (password) => {
    await authService.deleteAccount(password);
    endSession(ACCOUNT_DELETED_MESSAGE);
  }, [endSession]);

  /** Merge profile changes (name, profile image) into the session user. */
  const updateUser = useCallback((changes) => {
    setUser((prev) => {
      if (!prev) return prev;
      const merged = normalizeUser({ ...prev, ...changes });
      authService.setUser(merged);
      return merged;
    });
  }, []);

  const clearAuthNotice = useCallback(() => setAuthNotice(null), []);

  const value = {
    user,
    token,
    loading,
    login,
    register,
    logout,
    deleteAccount,
    updateUser,
    authNotice,
    clearAuthNotice,
    isAuthenticated: !!user && !!token,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
