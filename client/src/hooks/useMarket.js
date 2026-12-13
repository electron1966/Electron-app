import { useEffect, useRef, useSyncExternalStore } from 'react';
import { marketSocket } from '../api/marketSocket.js';

const useSocketState = (selector) =>
  useSyncExternalStore(marketSocket.subscribe, () => selector(marketSocket.getState()));

/** Live quote for one symbol ('BTC/USD'); re-renders only when that quote changes. */
export const useQuote = (symbol) => useSocketState((s) => s.quotes[symbol] ?? null);
export const useQuotes = () => useSocketState((s) => s.quotes);
export const useSocketStatus = () => useSocketState((s) => s.status);

/** Call `fn(event, data)` for the signed-in user's account events. */
export function useAccountEvents(fn) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => marketSocket.onAccount((e, d) => ref.current(e, d)), []);
}
