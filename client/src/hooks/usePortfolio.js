import { useEffect } from 'react';
import { portfolioApi } from '../api/endpoints.js';
import { useAccount } from '../context/AccountContext.jsx';
import { useAsync } from './useAsync.js';

/** Account summary; refetches on account events and every `intervalMs` (unrealised P&L moves with price). */
export function useSummary(intervalMs = 3000) {
  const { version } = useAccount();
  const state = useAsync(() => portfolioApi.summary(), []);
  const { refresh } = state;
  useEffect(() => {
    if (version) refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);
  useEffect(() => {
    const t = setInterval(refresh, intervalMs);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs]);
  return state;
}
