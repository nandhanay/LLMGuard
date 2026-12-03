import { useState } from 'react';
import { AlertCircle, ChevronDown, RefreshCw } from 'lucide-react';
import Logo from '../components/Logo';
import { useAuth, AuthContext } from './useAuth';
import './auth.css';

const AUTH_ERROR_MESSAGES = {
  network: 'Could not reach Google to finish sign-in. Check your connection.',
  expired: 'Your sign-in session expired before completion.',
  config: 'Google sign-in is misconfigured on the gateway.',
  denied: 'Google sign-in was cancelled.',
  failed: 'Sign-in with Google could not be completed.',
};

function readInitialCallbackError() {
  if (typeof window === 'undefined') return '';
  const code = new URLSearchParams(window.location.search).get('auth_error');
  if (!code) return '';
  return AUTH_ERROR_MESSAGES[code] || AUTH_ERROR_MESSAGES.failed;
}

export default function AuthGate({ children }) {
  const {
    user,
    authEnabled,
    authChecked,
    devLoginEnabled,
    loading,
    error,
    isFatalError,
    loginWithGoogle,
    devLogin,
    logout,
    refreshAuth,
  } = useAuth();

  const [devEmail, setDevEmail] = useState('');
  const [devName, setDevName] = useState('');
  const [devSubmitting, setDevSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [callbackError, setCallbackError] = useState(readInitialCallbackError);

  // 1. Initial loading state before first /auth/me check completes
  if (loading && !authChecked) {
    return (
      <div className="auth-loading-spinner" role="status" aria-live="polite">
        <div className="auth-dots" aria-hidden="true">
          <span className="auth-dot" />
          <span className="auth-dot" />
          <span className="auth-dot" />
        </div>
        <span>Checking session...</span>
      </div>
    );
  }

  // 2. Fatal connection / network error -> FAIL CLOSED with Retry button
  if (isFatalError) {
    return (
      <div className="auth-screen-container">
        <div className="auth-card">
          <div className="auth-header">
            <div className="auth-fatal-header">
              <AlertCircle size={18} aria-hidden="true" />
              <h1>Authentication Unavailable</h1>
            </div>
            <p>{error || 'Unable to connect to the authentication service.'}</p>
          </div>
          <button
            type="button"
            className="auth-dev-btn auth-retry-btn"
            onClick={refreshAuth}
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span>Retry Connection</span>
          </button>
        </div>
      </div>
    );
  }

  // 3. Only when backend explicitly confirms auth is disabled (auth_enabled === false)
  if (authChecked && !authEnabled) {
    return (
      <AuthContext.Provider value={{ user, authEnabled: false, logout, refreshAuth }}>
        {children}
      </AuthContext.Provider>
    );
  }

  // 4. User is authenticated with auth enabled -> render children with auth context
  if (authEnabled && user) {
    return (
      <AuthContext.Provider value={{ user, authEnabled: true, logout, refreshAuth }}>
        {children}
      </AuthContext.Provider>
    );
  }

  // 4. Unauthenticated -> Clean Login Screen
  const handleDevSubmit = async (e) => {
    e.preventDefault();
    if (!devEmail.trim()) {
      setFormError('Please enter an email address.');
      return;
    }
    try {
      setDevSubmitting(true);
      setFormError('');
      await devLogin(devEmail.trim(), devName.trim());
    } catch (err) {
      setFormError(err.message || 'Dev login failed');
    } finally {
      setDevSubmitting(false);
    }
  };

  const handleTryAgain = () => {
    setCallbackError('');
    setFormError('');
    if (typeof window !== 'undefined' && window.location.search.includes('auth_error')) {
      window.history.replaceState({}, '', window.location.pathname);
    }
    loginWithGoogle();
  };

  return (
    <div className="auth-screen-container">
      <div className="auth-card">
        <div className="auth-header auth-header--login">
          <Logo size={72} className="auth-logo" />
          <h1 className="auth-wordmark">LLMGuard</h1>
          <p>Local PII masking gateway for private LLM chats and documents.</p>
        </div>

        {/* Continue with Google button */}
        <button
          type="button"
          className="auth-google-btn"
          onClick={loginWithGoogle}
        >
          <svg className="auth-google-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="#4285F4"
              d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
            />
            <path
              fill="#34A853"
              d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
            />
            <path
              fill="#FBBC05"
              d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
            />
            <path
              fill="#EA4335"
              d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
            />
          </svg>
          <span>Continue with Google</span>
        </button>

        {/* Optional Dev Login collapsed disclosure */}
        {devLoginEnabled && (
          <details className="auth-dev-disclosure">
            <summary className="auth-dev-summary">
              <span>Developer login</span>
              <ChevronDown size={14} className="auth-dev-chevron" aria-hidden="true" />
            </summary>

            <form onSubmit={handleDevSubmit} className="auth-dev-section">
              <div className="auth-input-group">
                <label htmlFor="dev-email">Developer Email</label>
                <input
                  id="dev-email"
                  type="email"
                  className="auth-input"
                  placeholder="name@company.com"
                  value={devEmail}
                  onChange={(e) => setDevEmail(e.target.value)}
                  disabled={devSubmitting}
                  required
                />
              </div>

              <div className="auth-input-group">
                <label htmlFor="dev-name">Display Name (Optional)</label>
                <input
                  id="dev-name"
                  type="text"
                  className="auth-input"
                  placeholder="e.g. Lead Engineer"
                  value={devName}
                  onChange={(e) => setDevName(e.target.value)}
                  disabled={devSubmitting}
                />
              </div>

              <button
                type="submit"
                className="auth-dev-btn"
                disabled={devSubmitting}
              >
                <span>{devSubmitting ? 'Signing in...' : 'Sign in with Dev Email'}</span>
              </button>
            </form>
          </details>
        )}

        {(callbackError || formError || error) && (
          <div className="auth-error" role="alert">
            <div className="auth-error-msg">
              <AlertCircle size={15} aria-hidden="true" />
              <span>{callbackError || formError || error}</span>
            </div>
            {callbackError && (
              <button
                type="button"
                className="auth-try-again-btn"
                onClick={handleTryAgain}
              >
                Try again
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
