import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from './useAuth';
import { Button, EmptyState, Spinner } from '@ipoint/ui';
import { validateReturnUrl } from '../utils/url';

interface ProtectedRouteProps {
  children: React.ReactNode;
  /** If true, redirects authenticated users away (for login/register pages) */
  requireGuest?: boolean;
}

/**
 * Route guard that checks authentication state.
 * - If loading, shows a spinner.
 * - If the server cannot be reached, offers a retry and redirects nowhere.
 * - If unauthenticated and requires auth, redirects to /login with returnUrl.
 * - If authenticated and requireGuest is true, redirects to returnUrl or home.
 */
export function ProtectedRoute({
  children,
  requireGuest = false,
}: ProtectedRouteProps) {
  const { t } = useTranslation();
  const { isAuthenticated, isLoading, isUnavailable, retryRestore } = useAuth();
  const isSettled = !isLoading && !isUnavailable;
  const location = useLocation();
  const navigate = useNavigate();

  // Guest-only pages — redirect via effect to avoid concurrent render
  useEffect(() => {
    if (isSettled && requireGuest && isAuthenticated) {
      const returnUrl = new URLSearchParams(location.search).get('returnUrl');
      void navigate(validateReturnUrl(returnUrl) ?? '/', { replace: true });
    }
  }, [isSettled, requireGuest, isAuthenticated, location, navigate]);

  // Protected pages — redirect to login via effect
  useEffect(() => {
    if (isSettled && !requireGuest && !isAuthenticated) {
      const rawReturnUrl = location.pathname + location.search;
      const validatedReturnUrl = validateReturnUrl(rawReturnUrl);
      const redirectTo = validatedReturnUrl
        ? `/login?returnUrl=${encodeURIComponent(validatedReturnUrl)}`
        : '/login';
      void navigate(redirectTo, { replace: true });
    }
  }, [isSettled, requireGuest, isAuthenticated, location, navigate]);

  if (isLoading) {
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '100dvh',
        }}
      >
        <Spinner size="lg" label="Loading" />
      </div>
    );
  }

  if (isUnavailable) {
    return (
      <main role="alert">
        <EmptyState
          title={t('auth.restoreUnavailableTitle')}
          description={t('auth.restoreUnavailable')}
          action={
            <Button onClick={() => void retryRestore()}>
              {t('common.retry')}
            </Button>
          }
        />
      </main>
    );
  }

  // While redirecting (via effect), render nothing to avoid content flash
  if (
    (requireGuest && isAuthenticated) ||
    (!requireGuest && !isAuthenticated)
  ) {
    return null;
  }

  return <>{children}</>;
}
