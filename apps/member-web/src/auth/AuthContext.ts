/**
 * Auth context types — exported separately for type-only imports.
 */

export interface User {
  id: string;
  email: string;
  name?: string;
  phone?: string;
  countryCode?: string;
  kycStatus?: 'not_started' | 'pending' | 'approved' | 'rejected';
  createdAt: string;
}

export interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  /** The server could not say whether the member is still signed in. */
  isUnavailable: boolean;
  error: string | null;
}

export interface AuthActions {
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  retryRestore: () => Promise<void>;
  clearError: () => void;
}

export type AuthContextValue = AuthState & AuthActions;
