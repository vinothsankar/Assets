import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, apiGet, apiPost, setCsrfToken, setSessionExpiredHandler } from '@/api/client';

export interface AuthUser {
  id: string;
  email: string;
  name?: string;
  fullName?: string;
  role?: string;
  [k: string]: unknown;
}

interface SessionResponse {
  user: AuthUser;
  permissions: string[];
  csrfToken: string;
}

export type AuthStatus = 'loading' | 'authenticated' | 'anonymous';

export interface AuthContextValue {
  status: AuthStatus;
  user: AuthUser | null;
  permissions: ReadonlySet<string>;
  /** True after a 401 SESSION_EXPIRED until the next successful login. */
  sessionExpired: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

const EMPTY: ReadonlySet<string> = new Set();

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [permissions, setPermissions] = useState<ReadonlySet<string>>(EMPTY);
  const [sessionExpired, setSessionExpired] = useState(false);

  const apply = useCallback((s: SessionResponse) => {
    setCsrfToken(s.csrfToken ?? null);
    setUser(s.user);
    setPermissions(new Set(s.permissions ?? []));
    setStatus('authenticated');
  }, []);

  const clear = useCallback(() => {
    setCsrfToken(null);
    setUser(null);
    setPermissions(EMPTY);
    setStatus('anonymous');
  }, []);

  useEffect(() => {
    let cancelled = false;
    apiGet<SessionResponse>('/auth/me')
      .then((s) => !cancelled && apply(s))
      .catch(() => !cancelled && clear());
    return () => {
      cancelled = true;
    };
  }, [apply, clear]);

  useEffect(() => {
    setSessionExpiredHandler(() => {
      clear();
      setSessionExpired(true);
    });
    return () => setSessionExpiredHandler(null);
  }, [clear]);

  const login = useCallback(
    async (email: string, password: string) => {
      const s = await apiPost<SessionResponse>('/auth/login', { email, password });
      setSessionExpired(false);
      apply(s);
    },
    [apply],
  );

  const logout = useCallback(async () => {
    try {
      await apiPost('/auth/logout');
    } catch (e) {
      // An already-invalid session is effectively logged out.
      if (!(e instanceof ApiError) || e.status !== 401) throw e;
    }
    setSessionExpired(false);
    clear();
  }, [clear]);

  const value = useMemo<AuthContextValue>(
    () => ({ status, user, permissions, sessionExpired, login, logout }),
    [status, user, permissions, sessionExpired, login, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}

/** True when the signed-in user's role grants `key`. Used to hide or disable controls (Req 12.7). */
export function usePermission(key: string): boolean {
  return useAuth().permissions.has(key);
}
