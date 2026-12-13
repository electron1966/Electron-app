import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { authApi } from '../api/endpoints.js';
import { refreshSession, setAccessToken, setSessionExpiredHandler, getAccessToken } from '../api/client.js';
import { marketSocket } from '../api/marketSocket.js';

const AuthContext = createContext(null);
const TOKEN_REFRESH_MS = 12 * 60 * 1000; // access tokens live 15 minutes

export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'loading', user: null });

  const adopt = useCallback((session) => {
    setAccessToken(session.accessToken);
    marketSocket.setToken(session.accessToken);
    setState({ status: 'authenticated', user: session.user });
  }, []);

  const clear = useCallback(() => {
    setAccessToken(null);
    marketSocket.setToken(null);
    setState({ status: 'anonymous', user: null });
  }, []);

  // Restore the session from the refresh cookie on first load.
  useEffect(() => {
    setSessionExpiredHandler(clear);
    refreshSession().then(adopt, clear);
  }, [adopt, clear]);

  // Keep the access token (and the WebSocket's auth) fresh while signed in.
  useEffect(() => {
    if (state.status !== 'authenticated') return undefined;
    const t = setInterval(() => {
      refreshSession().then((s) => marketSocket.setToken(s.accessToken), clear);
    }, TOKEN_REFRESH_MS);
    return () => clearInterval(t);
  }, [state.status, clear]);

  const value = useMemo(
    () => ({
      ...state,
      login: async (email, password) => adopt(await authApi.login(email, password)),
      register: async (body) => adopt(await authApi.register(body)),
      logout: async () => {
        try {
          if (getAccessToken()) await authApi.logout();
        } finally {
          clear();
        }
      },
    }),
    [state, adopt, clear]
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
