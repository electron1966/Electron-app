/**
 * Binance public market data (no API key). Used for crypto quotes and klines.
 * https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints
 * USDT pairs are used as the USD proxy.
 */
import { getJson, ProviderError } from './http.js';

const NAME = 'BINANCE';
const INTERVAL = { '1m': '1m', '5m': '5m', '1h': '1h', '1D': '1d' };

export function createBinanceProvider(baseUrl) {
  const base = baseUrl.replace(/\/$/, '');

  return {
    name: NAME,
    supportsCandles: true,

    async ping() {
      await getJson(NAME, `${base}/api/v3/ping`, { timeoutMs: 4000 });
    },

    /** @returns Map<binanceSymbol, { bid, ask }> */
    async quotes(symbols) {
      const url = `${base}/api/v3/ticker/bookTicker?symbols=${encodeURIComponent(JSON.stringify(symbols))}`;
      const rows = await getJson(NAME, url);
      if (!Array.isArray(rows)) throw new ProviderError(NAME, 'unexpected bookTicker payload');
      const out = new Map();
      for (const r of rows) {
        const bid = Number(r.bidPrice);
        const ask = Number(r.askPrice);
        if (bid > 0 && ask >= bid) out.set(r.symbol, { bid, ask });
      }
      return out;
    },

    /** Klines → [{ time (unix s), open, high, low, close, volume }] oldest → newest. */
    async candles(symbol, timeframe, { startTimeSec, limit = 500 } = {}) {
      const params = new URLSearchParams({ symbol, interval: INTERVAL[timeframe], limit: String(Math.min(limit, 1000)) });
      if (startTimeSec) params.set('startTime', String(startTimeSec * 1000));
      const rows = await getJson(NAME, `${base}/api/v3/klines?${params}`);
      if (!Array.isArray(rows)) throw new ProviderError(NAME, 'unexpected klines payload');
      return rows.map((k) => ({
        time: Math.floor(k[0] / 1000),
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        volume: Number(k[5]),
      }));
    },
  };
}
