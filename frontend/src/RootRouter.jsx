import { lazy, Suspense, useEffect } from 'react';
import { navigate, usePathname } from './router.js';
import { useAuth } from './auth/useAuth.js';
import AuthGate from './auth/AuthGate.jsx';
import App from './App.jsx';

const LandingPage = lazy(() => import('./pages/LandingPage.jsx'));

function LandingRoute() {
  const { user, authEnabled, authChecked, loading } = useAuth();
  const hasAuthError = new URLSearchParams(window.location.search).has('auth_error');
  const shouldRedirectToApp = hasAuthError || (authChecked && (Boolean(user) || !authEnabled));

  useEffect(() => {
    if (shouldRedirectToApp) {
      const target = hasAuthError ? `/app${window.location.search}` : '/app';
      navigate(target, { replace: true });
    }
  }, [shouldRedirectToApp, hasAuthError]);

  if ((loading && !authChecked) || shouldRedirectToApp) {
    return (
      <div className="auth-loading-spinner" role="status" aria-live="polite">
        <div className="auth-dots" aria-hidden="true">
          <span className="auth-dot" />
          <span className="auth-dot" />
          <span className="auth-dot" />
        </div>
        <span>Loading...</span>
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div className="auth-loading-spinner" role="status" aria-live="polite">
          <span>Loading...</span>
        </div>
      }
    >
      <LandingPage onNavigateApp={() => navigate('/app')} />
    </Suspense>
  );
}

export default function RootRouter() {
  const pathname = usePathname();

  if (pathname === '/app' || pathname.startsWith('/app/')) {
    return (
      <AuthGate>
        <App />
      </AuthGate>
    );
  }

  return <LandingRoute />;
}
