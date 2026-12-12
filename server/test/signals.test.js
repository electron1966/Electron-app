/**
 * Unit tests for indicators, scoring and LLM guardrails (no DB, no network).
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ema, sma, rsi, macd, atr, bollinger, zScoreLast } from '../src/services/signals/indicators.js';
import { scoreSignal, MIN_CANDLES } from '../src/services/signals/scoring.js';
import { mergeReview } from '../src/services/signals/merge.js';
import { bridgeBars } from '../src/services/market/simulator.js';
import { CandleBook } from '../src/services/market/candleBook.js';

const close = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `expected ${a} ≈ ${b} (±${tol})`);

// Classic Wilder RSI worked example (StockCharts "RSI" article). The article
// shows 70.53 because it rounds the average gain/loss first; exact math gives 70.46.
const RSI_SAMPLE = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28];

test('sma / ema basics', () => {
  assert.deepEqual(sma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
  const e = ema([1, 2, 3, 4, 5], 3);
  assert.equal(e[2], 2); // seeded with SMA(1,2,3)
  close(e[3], 3, 1e-12); // 4*0.5 + 2*0.5
  close(e[4], 4, 1e-12);
});

test('rsi matches the Wilder worked example', () => {
  close(rsi(RSI_SAMPLE, 14)[14], 70.464, 0.001);
  assert.equal(rsi([1, 1, 1, 1, 1], 3)[3], 50);
  assert.equal(rsi([1, 2, 3, 4, 5], 3)[4], 100);
});

test('macd of a constant series is zero', () => {
  const m = macd(new Array(60).fill(10));
  assert.equal(m.line.at(-1), 0);
  assert.equal(m.histogram.at(-1), 0);
  assert.equal(m.histogram[20], null); // not enough data yet
});

test('atr equals the bar range for constant bars', () => {
  const n = 30;
  const out = atr(new Array(n).fill(11), new Array(n).fill(9), new Array(n).fill(10), 14);
  close(out.at(-1), 2, 1e-12);
});

test('bollinger bands collapse on a constant series', () => {
  const b = bollinger(new Array(25).fill(5), 20, 2);
  assert.equal(b.upper.at(-1), 5);
  assert.equal(b.lower.at(-1), 5);
});

test('zScoreLast', () => {
  close(zScoreLast([1, 2, 1, 2, 1, 2, 10], 6), 17, 1e-9);
});

// ── scoring ──
const ASSET = { symbol: 'TEST/USD', tickSize: 0.01, pricePrecision: 2 };
/** Deterministic noisy random walk with a per-bar drift (fraction of price). */
function series(n, drift, seed = 7, noise = 0.006) {
  let a = seed;
  const rand = () => {
    a = (a * 16807) % 2147483647;
    return a / 2147483647;
  };
  const normal = () => Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand());
  let prev = 100;
  return Array.from({ length: n }, (_, i) => {
    const c = prev * Math.exp(drift + noise * normal());
    const wick = prev * noise * 0.5;
    const bar = { time: i * 60, open: prev, high: Math.max(prev, c) + wick, low: Math.min(prev, c) - wick, close: c, volume: 100 + 20 * rand() };
    prev = c;
    return bar;
  });
}

test('steady uptrend → BUY with stop below and targets above price', () => {
  const s = scoreSignal(series(220, 0.003), ASSET);
  assert.equal(s.direction, 'BUY');
  assert.ok(s.confidence >= 5 && s.confidence <= 95);
  assert.ok(s.stopLoss < s.priceAtSignal && s.priceAtSignal < s.takeProfit1 && s.takeProfit1 < s.takeProfit2);
  assert.ok(s.entryLow <= s.entryHigh);
  assert.ok(s.riskReward >= 2.5 && s.riskReward <= 4);
  assert.match(s.rationale, /Bullish setup/);
});

test('steady downtrend → SELL with levels mirrored', () => {
  const s = scoreSignal(series(220, -0.003), ASSET);
  assert.equal(s.direction, 'SELL');
  assert.ok(s.stopLoss > s.priceAtSignal && s.priceAtSignal > s.takeProfit1 && s.takeProfit1 > s.takeProfit2);
});

test('choppy sideways market → HOLD without levels', () => {
  const s = scoreSignal(
    Array.from({ length: 220 }, (_, i) => {
      const c = i % 2 ? 100.4 : 100; // choppy sideways market
      return { time: i * 60, open: i % 2 ? 100 : 100.4, high: 100.6, low: 99.8, close: c, volume: 100 };
    }),
    ASSET
  );
  assert.equal(s.direction, 'HOLD');
  assert.equal(s.stopLoss, null);
  assert.equal(s.takeProfit1, null);
});

test('too few candles is rejected', () => {
  assert.throws(() => scoreSignal(series(MIN_CANDLES - 1, 0.001), ASSET), { code: 'INSUFFICIENT_DATA' });
});

// ── LLM guardrails ──
const RULES = {
  direction: 'BUY', confidence: 70, entryLow: 99, entryHigh: 101, stopLoss: 95,
  takeProfit1: 106, takeProfit2: 112, riskReward: 2.4, rationale: 'rules', indicators: {},
};
const review = (o) => ({ direction: 'BUY', confidence: 70, rationale: 'LLM says so.', keyRisks: [], ...o });

test('LLM agreeing keeps levels; confidence limited to ±15', () => {
  const m = mergeReview(RULES, review({ confidence: 99 }));
  assert.equal(m.direction, 'BUY');
  assert.equal(m.confidence, 85);
  assert.equal(m.stopLoss, 95);
  assert.equal(mergeReview(RULES, review({ confidence: 10 })).confidence, 55);
});

test('LLM cannot flip a BUY to SELL – result is HOLD with no levels', () => {
  const m = mergeReview(RULES, review({ direction: 'SELL', confidence: 90 }));
  assert.equal(m.direction, 'HOLD');
  assert.equal(m.stopLoss, null);
  assert.ok(m.confidence <= 65);
  assert.match(m.rationale, /did not confirm/);
});

test('LLM cannot turn a HOLD into a trade', () => {
  const hold = { ...RULES, direction: 'HOLD', confidence: 60, stopLoss: null, takeProfit1: null };
  const m = mergeReview(hold, review({ direction: 'BUY', confidence: 95 }));
  assert.equal(m.direction, 'HOLD');
  assert.equal(m.takeProfit1, null);
});

// ── market data helpers ──
test('bridgeBars ends exactly at the target price with valid OHLC', () => {
  const bars = bridgeBars({ fromClose: 100, toClose: 120, startTime: 0, count: 50, timeframe: '1h', annualVol: 0.5, volumePerSec: 1 });
  assert.equal(bars.length, 50);
  close(bars.at(-1).close, 120, 1e-9);
  assert.equal(bars[0].open, 100);
  for (const b of bars) assert.ok(b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close));
  assert.equal(bars[1].time - bars[0].time, 3600);
});

test('CandleBook rolls bars over on bucket boundaries', () => {
  const book = new CandleBook();
  book.applyTick(1, 10, 1, 60, 'SIMULATOR');
  book.applyTick(1, 12, 1, 90, 'SIMULATOR');
  book.applyTick(1, 9, 1, 119, 'SIMULATOR');
  const bar = book.getCurrent(1, '1m');
  assert.deepEqual([bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume], [60, 10, 12, 9, 9, 3]);
  book.applyTick(1, 11, 2, 120, 'SIMULATOR');
  const next = book.getCurrent(1, '1m');
  assert.deepEqual([next.time, next.open, next.close, next.volume], [120, 9, 11, 2]);
  assert.equal(book.getCurrent(1, '5m').time, 0); // still the same 5m bar
  assert.ok(book.takeDirty().length >= 4);
});
