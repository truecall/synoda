import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  type ReactNode,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiError,
  api,
  isUnauthorized,
  setCsrfToken,
  setUnauthorizedHandler,
} from '../lib/api';
import type { MeResponse, User, Workspace } from '../lib/types';

export type AuthStatus = 'loading' | 'authenticated' | 'anonymous' | 'error';

interface AuthContextValue {
  status: AuthStatus;
  me: MeResponse | null;
  user: User | null;
  workspaces: Workspace[];
  bootstrapError: unknown;
  refreshMe: () => Promise<void>;
  retryBootstrap: () => void;
  logout: () => Promise<void>;
  updateCsrfToken: (token: string) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const meQuery = useQuery<MeResponse | null>({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        const data = await api.get<MeResponse>('/me', undefined, { skipAuthHandler: true });
        setCsrfToken(data.csrf_token);
        return data;
      } catch (error) {
        if (isUnauthorized(error)) return null;
        throw error;
      }
    },
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  const me = meQuery.data ?? null;

  useEffect(() => {
    if (me) setCsrfToken(me.csrf_token);
    else if (meQuery.data === null) setCsrfToken(null);
  }, [me, meQuery.data]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setCsrfToken(null);
      void queryClient.cancelQueries();
      queryClient.clear();
      queryClient.setQueryData<MeResponse | null>(['me'], null);
    });
    return () => setUnauthorizedHandler(null);
  }, [queryClient]);

  const refreshMe = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ['me'] });
  }, [queryClient]);

  const retryBootstrap = useCallback(() => {
    void meQuery.refetch();
  }, [meQuery]);

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } catch (error) {
      // A revoked/expired session is fine; any other failure still ends the local session.
      if (!(error instanceof ApiError)) {
        // network errors are intentionally swallowed here — the local session is cleared below
      }
    }
    setCsrfToken(null);
    void queryClient.cancelQueries();
    queryClient.clear();
    queryClient.setQueryData<MeResponse | null>(['me'], null);
  }, [queryClient]);

  const updateCsrfToken = useCallback(
    (token: string) => {
      setCsrfToken(token);
      queryClient.setQueryData<MeResponse | null>(['me'], (previous) =>
        previous ? { ...previous, csrf_token: token } : previous,
      );
    },
    [queryClient],
  );

  const value = useMemo<AuthContextValue>(() => {
    let status: AuthStatus;
    if (meQuery.isPending) status = 'loading';
    else if (meQuery.isError) status = 'error';
    else status = me ? 'authenticated' : 'anonymous';
    return {
      status,
      me,
      user: me?.user ?? null,
      workspaces: me?.workspaces ?? [],
      bootstrapError: meQuery.error,
      refreshMe,
      retryBootstrap,
      logout,
      updateCsrfToken,
    };
  }, [me, meQuery.error, meQuery.isError, meQuery.isPending, logout, refreshMe, retryBootstrap, updateCsrfToken]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
