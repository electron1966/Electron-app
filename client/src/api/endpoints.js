/** One function per API endpoint. Symbols use the URL form (BTC-USD). */
import { get, post, patch, put, del } from './client.js';

export const toUrlSymbol = (s) => String(s).replace('/', '-');

export const authApi = {
  login: (email, password) => post('/auth/login', { email, password }),
  register: (body) => post('/auth/register', body),
  logout: () => post('/auth/logout'),
  me: () => get('/auth/me'),
  demoAvailable: () => get('/auth/demo').then((d) => d.available),
};

export const marketApi = {
  assets: () => get('/market/assets').then((d) => d.items),
  quotes: () => get('/market/quotes').then((d) => d.items),
  candles: (symbol, timeframe, limit = 300) =>
    get(`/market/candles/${toUrlSymbol(symbol)}`, { timeframe, limit }).then((d) => d.candles),
  status: () => get('/market/status'),
  watchlist: () => get('/market/watchlist').then((d) => d.items.map((a) => a.symbol)),
  addToWatchlist: (symbol) => put(`/market/watchlist/${toUrlSymbol(symbol)}`),
  removeFromWatchlist: (symbol) => del(`/market/watchlist/${toUrlSymbol(symbol)}`),
};

export const signalsApi = {
  generate: (symbol, timeframe, force = false) => post('/signals/generate', { symbol: toUrlSymbol(symbol), timeframe, force }),
  list: (params = {}) => get('/signals', { ...params, symbol: params.symbol ? toUrlSymbol(params.symbol) : undefined }),
  get: (id) => get(`/signals/${id}`),
};

export const ordersApi = {
  place: (order) => post('/orders', { ...order, symbol: toUrlSymbol(order.symbol) }),
  preview: (order) => post('/orders/preview', { ...order, symbol: toUrlSymbol(order.symbol) }),
  list: (params = {}) => get('/orders', params),
  get: (id) => get(`/orders/${id}`),
  cancel: (id) => del(`/orders/${id}`),
};

export const portfolioApi = {
  summary: () => get('/portfolio/summary'),
  positions: (params = {}) => get('/portfolio/positions', params),
  position: (id) => get(`/portfolio/positions/${id}`),
  updateProtection: (id, body) => patch(`/portfolio/positions/${id}`, body).then((d) => d.position),
  close: (id, quantity) => post(`/portfolio/positions/${id}/close`, quantity ? { quantity } : {}),
  trades: (params = {}) => get('/portfolio/trades', params),
  transactions: (params = {}) => get('/portfolio/transactions', params),
};
