import React, { createContext, useContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { loginWithResilience } from '../lib/api/login-resilience';
import { Role } from '@tingting/shared';
import { qk } from '../api/keys';
import { clearTokenIfCurrent, getToken, isCurrentToken, onStoredTokenChange } from '../lib/token';
import { AUTH_USER_ID_UNRESOLVABLE_MESSAGE } from '../lib/version-conflict-messages';
import {
  notifySessionIdentityChanged,
  onSessionExpired,
  type SessionIdentity,
} from '../lib/api/session';
import './useAuth.css';

export interface AuthUser {
  userId: number;
  username: string | null;
  email: string | null;
  phone: string | null;
  role: Role;
  fullName?: string;
  /** Legacy primary customer pointer retained for single-entity compatibility. */
  customerId?: number | null;
  /** Full legal-entity scope for CUSTOMER accounts. */
  customerIds?: number[];
  /** Clerk scope: assigned responsible units. */
  businessUnitIds?: number[];
  /** Clerk scope: explicit shipment assignments. */
  shipmentIds?: number[];
  /**
   * AC1 (ticket 18/11) — the ACTIVE nhóm CUS the session belongs to, from
   * GET /auth/me. CUS accounts only (other roles receive []).
   */
  cusGroups?: { id: number; name: string }[];
  capabilities?: string[];
}

type AuthUserWire = Omit<AuthUser, 'userId'> & { id?: number; userId?: number };

/** Login/profile endpoints use id; the application context uses userId. */
function normalizeAuthUser(user: AuthUserWire): AuthUser {
  const userId = user.id ?? user.userId;
  if (typeof userId !== 'number' || !Number.isInteger(userId) || userId <= 0) {
    throw new Error(AUTH_USER_ID_UNRESOLVABLE_MESSAGE);
  }
  return { ...user, userId };
}

interface AuthContextType {
  user: AuthUser | null;
  login: (identifier: string, password: string) => Promise<void>;
  logout: (opts?: { revoke?: boolean }) => void;
  updateUser: (updates: Pick<AuthUser, 'email' | 'phone' | 'username' | 'fullName'>) => void;
  isAuthenticated: boolean;
  loading: boolean;
  sessionExpired: boolean;
}

const AuthContext = createContext<AuthContextType>(null!);
const AUTH_API_BASE = import.meta.env.VITE_API_BASE || '/api';

function clearUserScopedQueries(queryClient: ReturnType<typeof useQueryClient>): void {
  const authMeHash = hashKey(qk.auth.me);
  queryClient.removeQueries({
    predicate: (query) => query.queryHash !== authMeHash,
  });
}

async function revokeToken(token: string): Promise<void> {
  const response = await fetch(`${AUTH_API_BASE}/auth/logout`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: '{}',
    // A revocation that can't reach the server must not hold the logout
    // hostage — abort after a bounded timeout.
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    // 401/403 means the token is already expired or revoked server-side —
    // the revocation goal is met, so treat it as done.
    if (response.status === 401 || response.status === 403) return;
    throw new Error(`Logout revocation failed with HTTP ${response.status}`);
  }
}

/** Audit-safe display fields for a session identity event. */
function identityOf(user: AuthUser): SessionIdentity {
  return { userId: user.userId, fullName: user.fullName ?? null, role: user.role };
}

/** True when the JWT is malformed or its exp has passed. JWT segments are
 *  base64URL (—/_ alphabet, stripped padding) and the payload body is UTF-8,
 *  so the raw segment must be normalized before atob and decoded through
 *  TextDecoder. Calling atob on the raw segment throws on most real tokens —
 *  which cleared the token and logged every cold boot out. */
export function isTokenExpired(token: string): boolean {
  try {
    const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    return typeof payload.exp === 'number' && payload.exp * 1000 < Date.now();
  } catch {
    return true;
  }
}

async function fetchAuthUser(signal?: AbortSignal): Promise<AuthUser | null> {
  const token = getToken();
  if (!token) return null;
  try {
    // Full-load bootstrap trusts the SERVER verdict, never a local decode:
    // a client clock ahead of the server (or any decode hiccup) must not
    // evict a token the server still honors (card 20260922_82 — cold-boot
    // logout deleted a server-valid token before any network call). Real
    // expiry stays enforced by the server's 401/403 below, at every API
    // boundary.
    return normalizeAuthUser(await api.get<AuthUserWire>('/auth/me', { signal }));
  } catch (err) {
    // Only clear credentials on genuine auth failures (401/403 = invalid,
    // expired, or revoked). Transient server/network errors (502/503/429)
    // must NOT evict a valid session — the query will retry on next refetch.
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      clearTokenIfCurrent(token);
      return null;
    }
    throw err;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [sessionExpired, setSessionExpired] = useState(false);
  const sessionTokenRef = useRef(getToken());
  /** Tracks the token currently being revoked so a second logout for the
   *  same token is idempotent, while a different account can still log out. */
  const revokingTokenRef = useRef<string | null>(null);

  // Cached at the TanStack level: login/logout invalidates the key, not the
  // entire app. The previous useEffect+fetch approach bypassed the cache
  // entirely, so every page mount re-fetched /auth/me.
  const { data: user = null, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: qk.auth.me,
    queryFn: ({ signal }) => fetchAuthUser(signal),
    networkMode: 'always',
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const syncStoredSession = useCallback((token: string | null) => {
    if (token === sessionTokenRef.current) return;
    // Snapshot the identity this tab was showing BEFORE the shared token
    // changed — the comparison after resync decides whether another tab
    // swapped the account (QA R27: swaps must be loud, never silent).
    const previousUser = queryClient.getQueryData<AuthUser | null>(qk.auth.me) ?? null;
    sessionTokenRef.current = token;
    api.resetSessionCaches();
    // Cancel every old actor query before removing its private cached data.
    void queryClient.cancelQueries();
    clearUserScopedQueries(queryClient);
    setSessionExpired(false);
    if (token) {
      void queryClient.resetQueries({ queryKey: qk.auth.me, exact: true })
        .then(() => {
          const nextUser = queryClient.getQueryData<AuthUser | null>(qk.auth.me) ?? null;
          if (previousUser && nextUser && nextUser.userId !== previousUser.userId) {
            notifySessionIdentityChanged({
              kind: 'cross-tab-login',
              previous: identityOf(previousUser),
              current: identityOf(nextUser),
            });
          }
        })
        .catch(() => {
          // A failed /me resync surfaces through the query's own error state;
          // the identity notice is strictly additive.
        });
    } else {
      queryClient.setQueryData(qk.auth.me, null);
      if (previousUser) {
        notifySessionIdentityChanged({ kind: 'cross-tab-logout', previous: identityOf(previousUser) });
      }
    }
  }, [queryClient]);

  const login = useCallback(
    async (identifier: string, password: string) => {
      const initiatingToken = getToken();
      // ENV-02 — the login POST carries its own resilience policy (one
      // retry on gateway/dropped/timeout failures, bounded wait, clear
      // failure message) — see lib/api/login-resilience.ts.
      const res = await loginWithResilience(() => api.post<{ token: string; user: AuthUserWire }>('/auth/login', {
        identifier,
        password,
      }));
      await queryClient.cancelQueries({ queryKey: qk.auth.me });
      if (!isCurrentToken(initiatingToken)) {
        syncStoredSession(getToken());
        throw new ApiError(409, { code: 'SESSION_CHANGED' }, 'Tài khoản đã thay đổi ở thẻ khác. Vui lòng kiểm tra phiên đăng nhập hiện tại.');
      }
      clearUserScopedQueries(queryClient);
      api.setToken(res.token);
      sessionTokenRef.current = res.token;
      setSessionExpired(false);
      queryClient.setQueryData(qk.auth.me, normalizeAuthUser(res.user));
    },
    [queryClient, syncStoredSession],
  );

  const finalizeLocalLogout = useCallback((expectedToken: string | null) => {
    if (!clearTokenIfCurrent(expectedToken)) {
      syncStoredSession(getToken());
      return false;
    }
    sessionTokenRef.current = null;
    void queryClient.cancelQueries({ queryKey: qk.auth.me });
    api.resetSessionCaches();
    clearUserScopedQueries(queryClient);
    queryClient.setQueryData(qk.auth.me, null);
    return true;
  }, [queryClient, syncStoredSession]);

  const logout = useCallback((opts?: { revoke?: boolean }) => {
    // Bind the button to the account rendered in this tab, not a newer
    // storage value learned by an unrelated late response.
    const token = sessionTokenRef.current;
    if (!token) {
      finalizeLocalLogout(token);
      return;
    }
    // Local teardown happens IMMEDIATELY — a revocation request that hangs
    // must never keep the user signed in.
    if (!finalizeLocalLogout(token)) return;
    // Skip revocation when the caller already revoked server-side (e.g.
    // change-password) or when the JWT is expired client-side.
    const shouldRevoke = opts?.revoke !== false && !isTokenExpired(token);
    if (!shouldRevoke) return;
    // Idempotent per token: if this exact token is already being revoked,
    // don't fire a duplicate. A *different* token (new account logout while
    // a previous revocation is pending) proceeds normally.
    if (revokingTokenRef.current === token) return;
    revokingTokenRef.current = token;
    // Bounded single attempt. Clear locally regardless of outcome so the
    // user is never held hostage. If revocation fails the remote session
    // may still be alive — callers accepting this trade-off pass revoke:false.
    revokeToken(token).catch(() => {
      console.warn('[auth] server-side token revocation failed; remote session may still be active');
    }).finally(() => {
      if (revokingTokenRef.current === token) {
        revokingTokenRef.current = null;
      }
    });
  }, [finalizeLocalLogout]);

  useEffect(
    () => onSessionExpired(() => {
      // The transport has already removed the rejected token. Only finish
      // that teardown if another tab has not established a newer session.
      if (finalizeLocalLogout(null)) setSessionExpired(true);
    }),
    [finalizeLocalLogout],
  );

  useEffect(() => onStoredTokenChange(syncStoredSession), [syncStoredSession]);

  const updateUser = useCallback(
    (updates: Pick<AuthUser, 'email' | 'phone' | 'username' | 'fullName'>) => {
      queryClient.setQueryData<AuthUser | null>(qk.auth.me, (prev) =>
        prev ? { ...prev, ...updates } : prev,
      );
    },
    [queryClient],
  );

  // Memoized so consumers only re-render when an auth-visible field actually
  // changes, not on unrelated provider re-renders.
  const value = useMemo(
    () => ({
      user,
      login,
      logout,
      updateUser,
      isAuthenticated: !!user,
      loading: isLoading,
      sessionExpired,
    }),
    [user, login, logout, updateUser, isLoading, sessionExpired],
  );

  return (
    <AuthContext.Provider value={value}>
      {error && !user ? <main className="auth-retry" aria-labelledby="auth-retry-title">
        <h1 id="auth-retry-title">Chưa tải được tài khoản</h1>
        <p role="alert">Máy chủ tạm thời không khả dụng. Phiên đăng nhập của bạn vẫn được giữ.</p>
        <button type="button" className="btn btn--primary" disabled={isFetching} onClick={() => void refetch()}>{isFetching ? 'Đang thử lại…' : 'Thử lại'}</button>
      </main> : children}
    </AuthContext.Provider>
  );
}

 
export function useAuth() {
  return useContext(AuthContext);
}
