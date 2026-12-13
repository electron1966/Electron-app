import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { marketApi } from '../api/endpoints.js';
import { marketSocket } from '../api/marketSocket.js';

const AssetsContext = createContext(null);

/** Asset metadata (precision, steps, leverage) loaded once; starts the live feed. */
export function AssetsProvider({ children }) {
  const [state, setState] = useState({ assets: [], loading: true, error: null });

  useEffect(() => {
    marketSocket.start();
    let cancelled = false;
    const load = (attempt = 0) =>
      marketApi.assets().then(
        (assets) => !cancelled && setState({ assets, loading: false, error: null }),
        (error) => {
          if (cancelled) return;
          setState((s) => ({ ...s, loading: false, error }));
          setTimeout(() => load(attempt + 1), Math.min(10_000, 1000 * 2 ** attempt));
        }
      );
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  const value = useMemo(() => {
    const bySymbol = Object.fromEntries(state.assets.map((a) => [a.symbol, a]));
    return { ...state, bySymbol, getAsset: (s) => bySymbol[String(s).toUpperCase().replace('-', '/')] ?? null };
  }, [state]);
  return <AssetsContext.Provider value={value}>{children}</AssetsContext.Provider>;
}

export const useAssets = () => useContext(AssetsContext);
