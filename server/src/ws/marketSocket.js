/**
 * WebSocket market feed at /ws (public market data, no auth needed).
 *
 * Server → client
 *   { type: 'snapshot', quotes: [...] }                   on connect
 *   { type: 'quotes',   quotes: [...] }                   every tick
 *   { type: 'candle',   symbol, timeframe, candle }       for subscribed pairs
 *   { type: 'subscribed' | 'unsubscribed', symbol, timeframe }
 *   { type: 'error', error, message }
 *   { type: 'authenticated', userId }                     after a valid auth message
 *   { type: 'account', event, data }                      the user's own order / position events
 *       event: order_open | order_filled | order_expired | order_cancelled | order_rejected
 *              | position_updated | position_closed | stop_out
 *
 * Client → server
 *   { type: 'subscribe',   symbol: 'BTC-USD', timeframe: '1m' }
 *   { type: 'unsubscribe', symbol: 'BTC-USD', timeframe: '1m' }
 *   { type: 'ping' }  → { type: 'pong' }
 *   { type: 'auth', token: '<access token>' }   opt in to account events; re-send
 *                                               a fresh token before it expires
 */
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { config } from '../config/env.js';
import { marketService } from '../services/market/marketService.js';
import { TIMEFRAMES, fromUrlSymbol } from '../utils/numbers.js';
import { verifyAccessToken } from '../services/authService.js';
import { tradingEvents } from '../services/trading/events.js';

const MAX_SUBSCRIPTIONS = 20;

function isSameOrigin(origin, req) {
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}
const HEARTBEAT_MS = 30_000;

const messageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('subscribe'), symbol: z.string().max(20), timeframe: z.enum(TIMEFRAMES) }),
  z.object({ type: z.literal('unsubscribe'), symbol: z.string().max(20), timeframe: z.enum(TIMEFRAMES) }),
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('auth'), token: z.string().min(10).max(2048) }),
]);

export function attachMarketSocket(server) {
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 4096,
    // Browsers must come from an allowed origin, or the same origin (client served by this server).
    verifyClient: ({ origin, req }) => !origin || config.clientOrigins.includes(origin) || isSameOrigin(origin, req),
  });

  const send = (ws, msg) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.subs = new Set(); // 'BTC/USD|1m'
    ws.on('pong', () => (ws.isAlive = true));
    send(ws, { type: 'snapshot', quotes: marketService.getQuotes() });

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = messageSchema.parse(JSON.parse(raw.toString()));
      } catch {
        return send(ws, { type: 'error', error: 'BAD_MESSAGE', message: 'Unrecognised message' });
      }
      if (msg.type === 'ping') return send(ws, { type: 'pong' });
      if (msg.type === 'auth') {
        try {
          const { userId } = verifyAccessToken(msg.token);
          ws.userId = userId;
          // Stop account events when the token expires (the client re-auths).
          ws.authExpiresAt = JSON.parse(Buffer.from(msg.token.split('.')[1], 'base64url').toString()).exp * 1000;
          return send(ws, { type: 'authenticated', userId });
        } catch (err) {
          ws.userId = null;
          return send(ws, { type: 'error', error: err.code || 'INVALID_TOKEN', message: 'Authentication failed' });
        }
      }

      const asset = marketService.getAsset(fromUrlSymbol(msg.symbol));
      if (!asset) return send(ws, { type: 'error', error: 'UNKNOWN_SYMBOL', message: `Unknown symbol ${msg.symbol}` });
      const key = `${asset.symbol}|${msg.timeframe}`;

      if (msg.type === 'subscribe') {
        if (!ws.subs.has(key) && ws.subs.size >= MAX_SUBSCRIPTIONS) {
          return send(ws, { type: 'error', error: 'TOO_MANY_SUBSCRIPTIONS', message: `Max ${MAX_SUBSCRIPTIONS}` });
        }
        ws.subs.add(key);
      } else {
        ws.subs.delete(key);
      }
      send(ws, { type: `${msg.type}d`, symbol: asset.urlSymbol, timeframe: msg.timeframe });
    });
  });

  const onQuotes = (quotes) => {
    const payload = JSON.stringify({ type: 'quotes', quotes });
    for (const ws of wss.clients) if (ws.readyState === ws.OPEN) ws.send(payload);
  };
  const onCandles = (updates) => {
    for (const ws of wss.clients) {
      if (!ws.subs?.size) continue;
      for (const u of updates) {
        if (ws.subs.has(`${u.symbol}|${u.timeframe}`)) {
          send(ws, { type: 'candle', symbol: u.symbol.replace('/', '-'), timeframe: u.timeframe, candle: u.bar });
        }
      }
    }
  };
  const onAccount = (userId, { event, data }) => {
    const payload = JSON.stringify({ type: 'account', event, data });
    for (const ws of wss.clients) {
      if (ws.userId === userId && ws.readyState === ws.OPEN) {
        if (Date.now() >= ws.authExpiresAt) {
          ws.userId = null;
          send(ws, { type: 'error', error: 'TOKEN_EXPIRED', message: 'Re-send auth with a fresh token' });
          continue;
        }
        ws.send(payload);
      }
    }
  };
  marketService.on('quotes', onQuotes);
  marketService.on('candles', onCandles);
  tradingEvents.on('account', onAccount);

  // Drop connections that stop answering pings.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  wss.on('close', () => {
    clearInterval(heartbeat);
    marketService.off('quotes', onQuotes);
    marketService.off('candles', onCandles);
    tradingEvents.off('account', onAccount);
  });
  return wss;
}
