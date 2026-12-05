import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { ErrorAlert } from './common';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 6;
const MAX_PASSWORD = 128;

/** Email + password sign-in / registration form shown on the login screen. */
const AuthForm = () => {
  const { login, register, authNotice, clearAuthNotice } = useAuth();
  const [authLoading, setAuthLoading] = useState(false);
  const [error, setError] = useState(null);
  const [isLogin, setIsLogin] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [formData, setFormData] = useState({ email: '', password: '', name: '' });

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (error) setError(null);
  };

  const switchMode = (login) => {
    setIsLogin(login);
    setError(null);
  };

  const validate = () => {
    const email = formData.email.trim();
    if (!isLogin && !formData.name.trim()) return 'Please enter your name.';
    if (!email || !EMAIL_PATTERN.test(email)) return 'Please enter a valid email address.';
    if (!formData.password) return 'Please enter your password.';
    if (!isLogin && formData.password.length < MIN_PASSWORD) {
      return `Your password must be at least ${MIN_PASSWORD} characters.`;
    }
    if (formData.password.length > MAX_PASSWORD) return `Your password must be at most ${MAX_PASSWORD} characters.`;
    return null;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (authLoading) return;
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }

    setAuthLoading(true);
    setError(null);
    if (clearAuthNotice) clearAuthNotice();
    try {
      if (isLogin) {
        await login(formData.email.trim(), formData.password);
      } else {
        await register(formData.email.trim(), formData.password, formData.name.trim());
      }
    } catch (err) {
      setError(err?.message || 'Something went wrong. Please try again.');
      setAuthLoading(false);
    }
    // On success this form unmounts (the app switches to the signed-in view)
  };

  return (
    <div className="auth-section">
      {authNotice && !error && (
        <ErrorAlert type="info" error={authNotice} onClose={clearAuthNotice} />
      )}
      {error && <ErrorAlert error={error} onClose={() => setError(null)} />}

      <div className="auth-form">
        <div className="auth-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={isLogin}
            className={isLogin ? 'auth-tab active' : 'auth-tab'}
            onClick={() => switchMode(true)}
            disabled={authLoading}
          >
            Login
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={!isLogin}
            className={!isLogin ? 'auth-tab active' : 'auth-tab'}
            onClick={() => switchMode(false)}
            disabled={authLoading}
          >
            Register
          </button>
        </div>

        <form onSubmit={handleSubmit} className="auth-form-content" noValidate>
          {!isLogin && (
            <div className="form-group">
              <label htmlFor="name">Name</label>
              <input
                type="text"
                id="name"
                name="name"
                value={formData.name}
                onChange={handleInputChange}
                placeholder="Your name"
                autoComplete="name"
                maxLength={100}
                disabled={authLoading}
              />
            </div>
          )}

          <div className="form-group">
            <label htmlFor="email">Email</label>
            <input
              type="email"
              id="email"
              name="email"
              value={formData.email}
              onChange={handleInputChange}
              placeholder="your@email.com"
              autoComplete="email"
              inputMode="email"
              disabled={authLoading}
            />
          </div>

          <div className="form-group">
            <label htmlFor="password">Password</label>
            <div className="password-field">
              <input
                type={showPassword ? 'text' : 'password'}
                id="password"
                name="password"
                value={formData.password}
                onChange={handleInputChange}
                placeholder={isLogin ? 'Your password' : `At least ${MIN_PASSWORD} characters`}
                autoComplete={isLogin ? 'current-password' : 'new-password'}
                maxLength={MAX_PASSWORD}
                disabled={authLoading}
              />
              <button
                type="button"
                className="password-toggle"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                disabled={authLoading}
              >
                {showPassword ? '🙈' : '👁️'}
              </button>
            </div>
            {!isLogin && <small className="form-hint">Use {MIN_PASSWORD}–{MAX_PASSWORD} characters.</small>}
          </div>

          <button type="submit" className="auth-submit-btn" disabled={authLoading}>
            {authLoading ? (isLogin ? 'Signing in…' : 'Creating account…') : isLogin ? 'Login' : 'Create account'}
          </button>
          {authLoading && (
            <p className="form-hint auth-wait-hint">The free server can take up to a minute to wake up — hang tight.</p>
          )}
        </form>
      </div>
    </div>
  );
};

export default AuthForm;
