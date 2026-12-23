import {
  createContext,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, type ApiClient } from '@ipoint/api-client';
import type { AuthContextValue, User } from './AuthContext';

export const AuthContext = createContext<AuthContextValue | null>(null);

/** Tells the other tabs who is signed in now. Carries no member data. */
const SESSION_CHANNEL = 'ipoint.member.session';

interface SessionMessage {
  userId: string | null;
}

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
  const [isUnavailable, setIsUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const userIdRef = useRef<string | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);
  /** Moves on whenever a session ends, so a late profile is not shown. */
  const sessionRef = useRef(0);

  const showUser = useCallback((next: User | null) => {
    if (!next) sessionRef.current += 1;
    userIdRef.current = next?.id ?? null;
    setUser(next);
    setError(null);
  }, []);

  const loadUser = useCallback(async (): Promise<User> => {
    const session = sessionRef.current;
    const { data } = await apiClient.get<User>('/members/me');
    if (session !== sessionRef.current)
      throw new ApiError(401, { code: 'SESSION_REVOKED' });
    showUser(data);
    return data;
  }, [apiClient, showUser]);

  const restore = useCallback(
    async (isCurrent: () => boolean = () => true) => {
      let unavailable = false;
      try {
        const result = await apiClient.restoreSession();
        if (!isCurrent()) return;
        unavailable = result === 'unavailable';
        if (result === 'restored') await loadUser();
      } catch (err: unknown) {
        if (!isCurrent()) return;
        const status = err instanceof ApiError ? err.status : 0;
        // This sign-in does not belong to an active member, so end it.
        if (status === 400 || status === 403) await apiClient.logout();
        else unavailable = status !== 401;
      }
      if (!isCurrent()) return;
      setIsUnavailable(unavailable);
      setIsLoading(false);
    },
    [apiClient, loadUser],
  );

  useEffect(() => {
    if (!autoRestore) return;
    let current = true;
    void restore(() => current);
    return () => {
      current = false;
    };
  }, [autoRestore, restore]);

  const retryRestore = useCallback(async () => {
    setIsLoading(true);
    await restore();
  }, [restore]);

  // ProtectedRoute owns redirects after authentication state changes.
  useEffect(() => {
    apiClient.onSessionExpired = () => showUser(null);
    return () => {
      apiClient.onSessionExpired = null;
    };
  }, [apiClient, showUser]);

  // Another tab signed out or signed in as someone else.
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(SESSION_CHANNEL);
    channelRef.current = channel;
    channel.onmessage = ({ data }: MessageEvent<SessionMessage>) => {
      if (userIdRef.current && userIdRef.current !== data.userId)
        apiClient.clearSession('SESSION_ACCOUNT_CHANGED');
    };
    return () => {
      channelRef.current = null;
      channel.close();
    };
  }, [apiClient]);

  // The browser can bring back a frozen page that missed those messages.
  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  const announce = useCallback((userId: string | null) => {
    channelRef.current?.postMessage({ userId } satisfies SessionMessage);
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      setError(null);
      try {
        await apiClient.login(email, password);
        try {
          announce((await loadUser()).id);
        } catch (err: unknown) {
          // Without this a reload would open a sign-in that just failed.
          await apiClient.logout();
          throw err;
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Login failed');
        throw err;
      }
    },
    [apiClient, loadUser, announce],
  );

  const logout = useCallback(async () => {
    // Removes the member's data at once. The sign-in form waits, because the
    // reply would also remove the cookie of a new sign-in.
    setIsLoading(true);
    showUser(null);
    const signedOut = apiClient.logout();
    announce(null);
    await signedOut;
    void navigate('/login');
    // Applied together with the navigation. Earlier, the page being left would
    // ask to be reopened, for whoever signs in next.
    startTransition(() => setIsLoading(false));
  }, [apiClient, navigate, showUser, announce]);

  const clearError = useCallback(() => setError(null), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isAuthenticated: user !== null,
      isLoading,
      isUnavailable,
      error,
      login,
      logout,
      retryRestore,
      clearError,
    }),
    [
      user,
      isLoading,
      isUnavailable,
      error,
      login,
      logout,
      retryRestore,
      clearError,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
