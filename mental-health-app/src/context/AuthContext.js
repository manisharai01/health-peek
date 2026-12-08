import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { Alert } from 'react-native';
import { authService, setUnauthorizedHandler } from '../services';

const AuthContext = createContext(null);

// Fields the app relies on; /auth/me is the source of truth for them.
const pickUser = (u) => (u ? {
  id: u.id,
  email: u.email,
  full_name: u.full_name ?? null,
  name: u.full_name ?? u.name ?? null,
  profile_image: u.profile_image ?? null,
  is_admin: !!u.is_admin,
  created_at: u.created_at,
} : null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);
  const mounted = useRef(true);
  // Tracks the session synchronously, so late responses can't resurrect or re-expire a session.
  const signedIn = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Session expiry anywhere in the app (any 401 except login/register) logs the user out once.
  useEffect(() => {
    setUnauthorizedHandler(async () => {
      if (!mounted.current || !signedIn.current) return;
      signedIn.current = false;
      setUser(null);
      setToken(null);
      Alert.alert('Session expired', 'Your session expired. Please sign in again.');
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const fresh = await authService.getCurrentUser();
      if (!mounted.current || !signedIn.current || !fresh) return null;
      const merged = pickUser(fresh);
      setUser(merged);
      await authService.saveUser(merged);
      return merged;
    } catch {
      // Network problems keep the cached user; a 401 is handled by the unauthorized handler.
      return null;
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const savedToken = await authService.getToken();
        const savedUser = await authService.getUser();
        if (savedToken) {
          signedIn.current = true;
          setToken(savedToken);
          setUser(pickUser(savedUser) || { email: '' });
          // Refresh profile (image, admin flag) in the background without blocking startup.
          refreshUser();
        }
      } catch (error) {
        await authService.clearAuth().catch(() => {});
      } finally {
        if (mounted.current) setLoading(false);
      }
    })();
  }, [refreshUser]);

  const login = useCallback(async (email, password) => {
    const data = await authService.login(email, password);
    signedIn.current = true;
    setToken(data.access_token);
    setUser(pickUser(data.user));
    return data;
  }, []);

  const register = useCallback(async (email, password, name) => {
    const data = await authService.register(email, password, name);
    signedIn.current = true;
    setToken(data.access_token);
    setUser(pickUser(data.user));
    return data;
  }, []);

  const logout = useCallback(async () => {
    signedIn.current = false;
    await authService.logout();
    setUser(null);
    setToken(null);
  }, []);

  /** Delete the account on the server, then sign out here. Throws, still signed in, if it wasn't deleted. */
  const deleteAccount = useCallback(async (password) => {
    await authService.deleteAccount(password);
    signedIn.current = false;
    setUser(null);
    setToken(null);
    Alert.alert('Account deleted', 'Your account and all of its data have been deleted.');
  }, []);

  const updateUser = useCallback((updatedUser) => {
    const next = pickUser(updatedUser);
    setUser(next);
    authService.saveUser(next);
  }, []);

  const value = {
    user,
    token,
    loading,
    isAuthenticated: !!user && !!token,
    login,
    register,
    logout,
    deleteAccount,
    updateUser,
    refreshUser,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
}

export default AuthContext;
