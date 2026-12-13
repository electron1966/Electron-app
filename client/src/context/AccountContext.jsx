import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAccountEvents } from '../hooks/useMarket.js';
import { useToast } from './ToastContext.jsx';
import { qty } from '../utils/format.js';

const AccountContext = createContext(null);

const describe = (event, data) => {
  const o = data?.order;
  const label = o ? `${o.side} ${qty(o.quantity)} ${o.symbol}` : '';
  switch (event) {
    case 'order_filled':
      return o?.source === 'USER' ? null : { tone: 'info', text: `${o?.source?.replace('_', ' ')} order filled: ${label}` };
    case 'order_rejected':
      return { tone: 'error', text: `Limit order rejected: ${label} – ${o?.rejectReason ?? ''}` };
    case 'position_closed':
      return { tone: data.reason === 'STOP_LOSS' ? 'error' : 'success', text: `${data.reason === 'STOP_LOSS' ? 'Stop-loss' : 'Take-profit'} hit: ${label}` };
    case 'stop_out':
      return { tone: 'error', text: `Stop-out: margin level ${data.marginLevel}% – closed ${label}` };
    default:
      return null;
  }
};

// One user action produces a local bump plus one or more websocket events;
// collapse a burst into a single refetch.
const COALESCE_MS = 150;

/**
 * `version` bumps on every account event (fills, cancels, SL/TP, stop-out)
 * and after the user's own actions, so portfolio views can refetch.
 */
export function AccountProvider({ children }) {
  const [version, setVersion] = useState(0);
  const toast = useToast();
  const timer = useRef(null);
  const bump = useCallback(() => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      setVersion((v) => v + 1);
    }, COALESCE_MS);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  useAccountEvents((event, data) => {
    bump();
    // Engine-driven fills deserve a notification; the user's own orders are confirmed in the ticket.
    const isEngineFill = event === 'order_filled' && data?.order?.type === 'LIMIT' && data?.order?.source === 'USER' && data?.order?.timeInForce === 'GTC';
    const msg = isEngineFill
      ? { tone: 'success', text: `Limit order filled: ${data.order.side} ${qty(data.order.quantity)} ${data.order.symbol}` }
      : describe(event, data);
    if (msg) toast(msg.text, msg.tone);
  });

  const value = useMemo(() => ({ version, bump }), [version, bump]);
  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}

export const useAccount = () => useContext(AccountContext);
