import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import {
  fetchAuthMe,
  logoutUser,
  devLoginApi,
  getGoogleLoginUrl,
  setOnUnauthorized,
} from '../api';

export const AuthContext = createContext(null);

export function useAuthContext() {
  const context = useContext(AuthContext);
  if (!context) {
    return {
      user: null,
      authEnabled: false,
      logout: () => {},
      refreshAuth: () => {},
    };
  }
  return context;
}

export function useAuth() {
  const [user, setUser] = useState(null);
  const [authEnabled, setAuthEnabled] = useState(true); // Fail closed by default
  const [authChecked, setAuthChecked] = useState(false);
  const [devLoginEnabled, setDevLoginEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [isFatalError, setIsFatalError] = useState(false);

  const refreshAuth = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      setIsFatalError(false);
      const data = await fetchAuthMe();
      setAuthEnabled(data.auth_enabled === true);
      setDevLoginEnabled(Boolean(data.dev_login_enabled));
      if (data.authenticated && data.user) {
        setUser(data.user);
      } else {
        setUser(null);
      }
      setAuthChecked(true);
    } catch (err) {
      setError(err.message || 'Failed to check authentication status');
      setIsFatalError(true);
      setUser(null);
      setAuthEnabled(true); // Fail closed!
      setAuthChecked(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;

    async function load() {
      try {
        const data = await fetchAuthMe();
        if (!active) return;
        setAuthEnabled(data.auth_enabled === true);
        setDevLoginEnabled(Boolean(data.dev_login_enabled));
        if (data.authenticated && data.user) {
          setUser(data.user);
        } else {
          setUser(null);
        }
        setAuthChecked(true);
        setIsFatalError(false);
      } catch (err) {
        if (!active) return;
        setError(err.message || 'Unable to connect to authentication gateway.');
        setIsFatalError(true);
        setUser(null);
        setAuthEnabled(true); // Fail closed!
        setAuthChecked(true);
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    load();

    // When an API call returns 401, redirect back to login state
    setOnUnauthorized(() => {
      setUser(null);
      setError('Your session has expired. Please log in again.');
    });

    return () => {
      active = false;
    };
  }, []);

  const loginWithGoogle = () => {
    window.location.href = getGoogleLoginUrl();
  };

  const devLogin = async (email, name = '') => {
    try {
      setLoading(true);
      setError('');
      const res = await devLoginApi(email, name);
      if (res.user) {
        setUser(res.user);
      }
      return res;
    } catch (err) {
      setError(err.message || 'Dev login failed');
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const logout = async () => {
    try {
      await logoutUser();
    } catch {
      // Ignore network errors on logout
    } finally {
      setUser(null);
      await refreshAuth();
    }
  };

  return {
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
  };
}
