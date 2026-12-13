/**
 * WebSocket connection to /ws as a small external store.
 *  - quotes:   latest quote per symbol (snapshot + every tick)
 *  - status:   'connecting' | 'open' | 'closed'
 *  - candles:  per-(symbol,timeframe) listeners, re-subscribed on reconnect
 *  - account:  the signed-in user's order/position events (after `auth`)
 * Reconnects with exponential backoff (1s → 15s).
 */
const WS_URL =
  import.meta.env.VITE_WS_URL ||
  (typeof window !== 'undefined' ? `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws` : '');

let ws = null;
let retry = 0;
let reconnectTimer = null;
let token = null;
let started = false;

let state = { status: 'closed', quotes: {}, authenticated: false, lastTickAt: null };
const listeners = new Set();
const candleListeners = new Map(); // 'BTC-USD|1m' → Set<fn>
const accountListeners = new Set();

const emit = () => listeners.forEach((l) => l());
const setState = (patch) => {
  state = { ...state, ...patch };
  emit();
};
const send = (msg) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));

function applyQuotes(list, replace = false) {
  const quotes = replace ? {} : { ...state.quotes };
  for (const q of list) quotes[q.symbol] = q;
  setState({ quotes, lastTickAt: Date.now() });
}

function connect() {
  clearTimeout(reconnectTimer);
  setState({ status: 'connecting' });
  ws = new WebSocket(WS_URL);
  ws.onopen = () => {
    retry = 0;
    setState({ status: 'open' });
    if (token) send({ type: 'auth', token });
    for (const key of candleListeners.keys()) {
      const [symbol, timeframe] = key.split('|');
      send({ type: 'subscribe', symbol, timeframe });
    }
  };
  ws.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    switch (msg.type) {
      case 'snapshot':
        return applyQuotes(msg.quotes, true);
      case 'quotes':
        return applyQuotes(msg.quotes);
      case 'candle':
        return candleListeners.get(`${msg.symbol}|${msg.timeframe}`)?.forEach((fn) => fn(msg.candle));
      case 'authenticated':
        return setState({ authenticated: true });
      case 'account':
        return accountListeners.forEach((fn) => fn(msg.event, msg.data));
      case 'error':
        if (msg.error === 'TOKEN_EXPIRED' || msg.error === 'INVALID_TOKEN') setState({ authenticated: false });
        return undefined;
      default:
        return undefined;
    }
  };
  ws.onclose = () => {
    setState({ status: 'closed', authenticated: false });
    if (!started) return;
    const delay = Math.min(15_000, 1000 * 2 ** retry++);
    reconnectTimer = setTimeout(connect, delay);
  };
  ws.onerror = () => ws?.close();
}

export const marketSocket = {
  start() {
    if (started) return;
    started = true;
    connect();
  },
  stop() {
    started = false;
    clearTimeout(reconnectTimer);
    ws?.close();
  },
  /** Send (or clear) the access token used for account events. */
  setToken(t) {
    token = t || null;
    if (token) send({ type: 'auth', token });
    else setState({ authenticated: false });
  },
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  getState: () => state,
  onCandle(symbol, timeframe, fn) {
    const key = `${symbol.replace('/', '-')}|${timeframe}`;
    if (!candleListeners.has(key)) {
      candleListeners.set(key, new Set());
      send({ type: 'subscribe', symbol: key.split('|')[0], timeframe });
    }
    candleListeners.get(key).add(fn);
    return () => {
      const set = candleListeners.get(key);
      set?.delete(fn);
      if (set && set.size === 0) {
        candleListeners.delete(key);
        send({ type: 'unsubscribe', symbol: key.split('|')[0], timeframe });
      }
    };
  },
  onAccount(fn) {
    accountListeners.add(fn);
    return () => accountListeners.delete(fn);
  },
};
