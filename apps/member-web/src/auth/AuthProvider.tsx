import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import type { ApiClient } from '@ipoint/api-client';
import type { AuthContextValue, User } from './AuthContext';

export const AuthContext = createContext<AuthContextValue | null>(null);

interface AuthProviderProps {
  children: ReactNode;
  apiClient: ApiClient;
  /** If true, the provider will attempt to restore the session on mount. */
  autoRestore?: boolean;
}

export function AuthProvider({
  children,
  apiClient,
  autoRestore = true,
}: AuthProviderProps) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(autoRestore);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const restoreRequestRef = useRef<{
    client: ApiClient;
    result: Promise<boolean>;
  } | null>(null);

  const loadUser = useCallback(async () => {
    try {
      const response = await apiClient.get<User>('/members/me');
      setUser(response.data);
      setError(null);
    } catch {
      setUser(null);
      throw new Error('Failed to load user profile');
    }
  }, [apiClient]);

  // Attempt to restore session by calling the refresh endpoint on page load
  useEffect(() => {
    if (!autoRestore) return;
    if (restoreRequestRef.current?.client !== apiClient) {
      restoreRequestRef.current = {
        client: apiClient,
        result: apiClient.attemptSessionRestore(),
      };
    }
    // Each effect subscribes to the same restore, including StrictMode replays.
    const request = restoreRequestRef.current.result;

    let cancelled = false;
    const restore = async () => {
      try {
        const restored = await request;
        if (cancelled) return;
        if (restored) {
          // Fetch user profile after successful refresh
          await loadUser();
        }
      } catch {
        // Ignore — still in loading state cleared below
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };
    void restore();
    return () => {
      cancelled = true;
    };
  }, [autoRestore, apiClient, loadUser]);

  // Listen for session-expired events from the API client
  useEffect(() => {
    const handleExpired = () => {
      setUser(null);
      setError(null);
      setIsLoading(false);
    };

    window.addEventListener('ipoint:session-expired', handleExpired);
    return () => {
      window.removeEventListener('ipoint:session-expired', handleExpired);
    };
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      setError(null);
      setIsLoading(true);
      try {
        await apiClient.login(email, password);
        await loadUser();
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Login failed';
        setError(message);
        throw err;
      } finally {
        setIsLoading(false);
      }
    },
    [apiClient, loadUser],
  );

  const logout = useCallback(async () => {
    try {
      await apiClient.post('/auth/logout', undefined, { skipAuth: true });
    } catch {
      // Even if the server call fails, clear local state
    }
    apiClient.clearSession();
    setUser(null);
    setError(null);
    void navigate('/login');
  }, [apiClient, navigate]);

  const refresh = useCallback(async () => {
    try {
      const restored = await apiClient.attemptSessionRestore();
      if (restored) {
        await loadUser();
      } else {
        setUser(null);
      }
    } catch {
      setUser(null);
    }
  }, [apiClient, loadUser]);

  const clearError = useCallback(() => setError(null), []);

  // A failed restore also clears the client on a fresh guest visit.
  // ProtectedRoute owns redirects after authentication state changes.
  useEffect(() => {
    apiClient.onSessionExpired = () => {
      setUser(null);
      setError(null);
    };
    return () => {
      apiClient.onSessionExpired = null;
    };
  }, [apiClient]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isAuthenticated: user !== null,
      isLoading,
      error,
      login,
      logout,
      refresh,
      clearError,
    }),
    [user, isLoading, error, login, logout, refresh, clearError],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
