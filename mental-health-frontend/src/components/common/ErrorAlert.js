import React from 'react';
import './ErrorAlert.css';

const ICONS = { error: '⚠️', warning: '⚠️', info: 'ℹ️', success: '✅' };

/**
 * Inline alert. `error` is a string or an Error whose message is already readable
 * (the API layer turns server errors into plain sentences).
 */
const ErrorAlert = ({ error, onClose, title = null, type = 'error' }) => {
  if (!error) return null;

  const message = typeof error === 'string'
    ? error
    : (error && error.message) || 'Something went wrong. Please try again.';
  const variant = ICONS[type] ? type : 'error';

  return (
    <div
      className={`error-alert error-alert--${variant}`}
      role={variant === 'error' ? 'alert' : 'status'}
      aria-live={variant === 'error' ? 'assertive' : 'polite'}
    >
      <div className="error-alert__content">
        <div className="error-alert__icon" aria-hidden="true">{ICONS[variant]}</div>
        <div className="error-alert__text">
          {title && <h4 className="error-alert__title">{title}</h4>}
          <p className="error-alert__message">{message}</p>
        </div>
        {onClose && (
          <button type="button" className="error-alert__close" onClick={onClose} aria-label="Dismiss">
            ×
          </button>
        )}
      </div>
    </div>
  );
};

export default ErrorAlert;
