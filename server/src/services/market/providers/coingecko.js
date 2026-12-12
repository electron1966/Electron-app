/**
 * CoinGecko simple price (crypto fallback when Binance is unreachable).
 * Works without a key at low rate limits; a demo key raises them.
 * Quotes only (mid price) – candles are then built locally from ticks.
 */
import { getJson, ProviderError } from './http.js';

const NAME = 'COINGECKO';

export function createCoinGeckoProvider(apiKey) {
  const base = 'https://api.coingecko.com/api/v3';
  const headers = apiKey ? { 'x-cg-demo-api-key': apiKey } : {};

  return {
    name: NAME,
    supportsCandles: false,
    minPollMs: apiKey ? 10_000 : 30_000,

    async ping() {
      await getJson(NAME, `${base}/ping`, { headers, timeoutMs: 4000 });
    },

    /** @returns Map<coingeckoId, { mid }> */
    async quotes(ids) {
      const url = `${base}/simple/price?ids=${encodeURIComponent(ids.join(','))}&vs_currencies=usd`;
      const data = await getJson(NAME, url, { headers });
      if (!data || typeof data !== 'object') throw new ProviderError(NAME, 'unexpected payload');
      const out = new Map();
      for (const id of ids) {
        const mid = Number(data[id]?.usd);
        if (mid > 0) out.set(id, { mid });
      }
      return out;
    },
  };
}
