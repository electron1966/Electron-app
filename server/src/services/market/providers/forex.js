/**
 * Live forex quote providers. Each returns mid prices; the market service
 * applies the asset's typical spread to derive bid/ask.
 *
 *   TwelveData       – /price, batch of symbols, 1 credit per symbol; the free
 *                      plan allows 8 credits/min and 800/day (midnight UTC)
 *   Alpha Vantage    – CURRENCY_EXCHANGE_RATE, one pair per call, 25 calls/day free
 *   ExchangeRate-API – /latest/USD, a daily reference rate (coarse; last resort)
 *
 * Poll intervals are chosen to stay inside free-tier limits.
 */
import { getJson, ProviderError } from './http.js';

/** Keep 10% of the daily allowance spare for restarts and re-probes. */
const DAILY_HEADROOM = 0.9;

/**
 * Poll interval that keeps `symbols` symbols (1 credit each per call) inside
 * the plan's per-minute and per-day credit limits. perDay 0 = no daily cap.
 */
export function twelveDataPollMs(symbols, { perMinute = 8, perDay = 800 } = {}) {
  const minuteMs = Math.ceil((60_000 * symbols) / perMinute);
  const dayMs = perDay > 0 ? Math.ceil((86_400_000 * symbols) / (perDay * DAILY_HEADROOM)) : 0;
  return Math.max(minuteMs, dayMs);
}

export function createTwelveDataProvider(apiKey, credits = {}) {
  const NAME = 'TWELVEDATA';
  // Header auth (Twelve Data's recommended method) keeps the key out of URLs and logs.
  const headers = { Authorization: `apikey ${apiKey}` };
  return {
    name: NAME,
    supportsCandles: false,
    minPollMs: 30_000,
    pollMsFor: (symbols) => twelveDataPollMs(symbols, credits),
    async ping() {},
    /** @param pairs e.g. ['EUR/USD'] → Map<pair, { mid }> */
    async quotes(pairs) {
      const url = `https://api.twelvedata.com/price?symbol=${encodeURIComponent(pairs.join(','))}`;
      const data = await getJson(NAME, url, { headers });
      if (data?.status === 'error') throw new ProviderError(NAME, data.message || 'API error', data.code);
      // Single symbol → { price }, many → { 'EUR/USD': { price } }
      const out = new Map();
      if (pairs.length === 1) {
        const mid = Number(data?.price);
        if (mid > 0) out.set(pairs[0], { mid });
      } else {
        for (const p of pairs) {
          const mid = Number(data?.[p]?.price);
          if (mid > 0) out.set(p, { mid });
        }
      }
      return out;
    },
  };
}

export function createAlphaVantageProvider(apiKey) {
  const NAME = 'ALPHAVANTAGE';
  let cursor = 0; // rotate through pairs: one call per poll to respect the daily cap
  return {
    name: NAME,
    supportsCandles: false,
    minPollMs: 20 * 60_000,
    async ping() {},
    async quotes(pairs) {
      const pair = pairs[cursor++ % pairs.length];
      const [from, to] = pair.split('/');
      const url =
        `https://www.alphavantage.co/query?function=CURRENCY_EXCHANGE_RATE` +
        `&from_currency=${from}&to_currency=${to}&apikey=${encodeURIComponent(apiKey)}`;
      const data = await getJson(NAME, url);
      const rate = data?.['Realtime Currency Exchange Rate'];
      if (!rate) throw new ProviderError(NAME, data?.Note || data?.Information || 'no rate in response');
      const bid = Number(rate['8. Bid Price']);
      const ask = Number(rate['9. Ask Price']);
      const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : Number(rate['5. Exchange Rate']);
      return new Map(mid > 0 ? [[pair, { mid }]] : []);
    },
  };
}

export function createExchangeRateProvider(apiKey) {
  const NAME = 'EXCHANGERATE';
  return {
    name: NAME,
    supportsCandles: false,
    minPollMs: 60 * 60_000,
    async ping() {},
    async quotes(pairs) {
      const data = await getJson(NAME, `https://v6.exchangerate-api.com/v6/${encodeURIComponent(apiKey)}/latest/USD`);
      if (data?.result !== 'success') throw new ProviderError(NAME, data?.['error-type'] || 'API error');
      const rates = data.conversion_rates || {};
      const usdTo = (ccy) => (ccy === 'USD' ? 1 : Number(rates[ccy]));
      const out = new Map();
      for (const p of pairs) {
        const [base, quote] = p.split('/');
        // rates are "1 USD = x CCY", so BASE/QUOTE = usdTo(QUOTE) / usdTo(BASE)
        const mid = usdTo(quote) / usdTo(base);
        if (Number.isFinite(mid) && mid > 0) out.set(p, { mid });
      }
      return out;
    },
  };
}
