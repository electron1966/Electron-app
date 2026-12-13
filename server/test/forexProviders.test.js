import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { twelveDataPollMs, createTwelveDataProvider } from '../src/services/market/providers/forex.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('Twelve Data pacing: 3 pairs on the free plan stay under 800 credits/day', () => {
  const ms = twelveDataPollMs(3, { perMinute: 8, perDay: 800 });
  assert.equal(ms, 360_000); // every 6 minutes
  const creditsPerDay = (86_400_000 / ms) * 3;
  assert.ok(creditsPerDay <= 800 * 0.9, `${creditsPerDay} credits/day`);
});

test('Twelve Data pacing: no daily cap → limited by credits per minute', () => {
  assert.equal(twelveDataPollMs(3, { perMinute: 8, perDay: 0 }), 22_500); // 8 credits/min
  assert.equal(twelveDataPollMs(3, { perMinute: 55, perDay: 0 }), 3_273);
});

test('Twelve Data: key goes in the Authorization header, never the URL', async () => {
  let seen;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), auth: init.headers.Authorization };
    return new Response(JSON.stringify({ 'EUR/USD': { price: '1.08512' }, 'USD/JPY': { price: '151.234' } }));
  };
  const p = createTwelveDataProvider('secret-key-123');
  const out = await p.quotes(['EUR/USD', 'USD/JPY']);
  assert.equal(seen.auth, 'apikey secret-key-123');
  assert.ok(!seen.url.includes('secret-key-123'));
  assert.ok(seen.url.startsWith('https://api.twelvedata.com/price?symbol=EUR%2FUSD%2CUSD%2FJPY'));
  assert.deepEqual(Object.fromEntries(out), { 'EUR/USD': { mid: 1.08512 }, 'USD/JPY': { mid: 151.234 } });
});

test('Twelve Data: API errors (e.g. credits used up) become ProviderErrors', async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ code: 429, status: 'error', message: 'You have run out of API credits for the day.' }));
  await assert.rejects(createTwelveDataProvider('k').quotes(['EUR/USD']), /TWELVEDATA: You have run out of API credits/);
});
