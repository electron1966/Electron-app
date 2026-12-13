import { test, expect } from 'vitest';
import { estimateOrder, validateOrder, quoteToUsd, unrealizedPnl, isMultipleOf } from './orderMath.js';

const btc = { symbol: 'BTC/USD', baseCurrency: 'BTC', quoteCurrency: 'USD', qtyStep: 0.0001, minQty: 0.0001, maxQty: 100, tickSize: 0.01, maxLeverage: 1 };
const jpy = { symbol: 'USD/JPY', baseCurrency: 'USD', quoteCurrency: 'JPY', qtyStep: 1000, minQty: 1000, maxQty: 1e7, tickSize: 0.001, maxLeverage: 30 };
const quotes = { 'BTC/USD': { bid: 99990, ask: 100010, price: 100000 }, 'USD/JPY': { bid: 149.99, ask: 150.01, price: 150 } };

test('quoteToUsd', () => {
  expect(quoteToUsd(btc, quotes)).toBe(1);
  expect(quoteToUsd(jpy, quotes)).toBeCloseTo(1 / 150);
  expect(quoteToUsd({ quoteCurrency: 'CHF' }, quotes)).toBe(null);
});

test('market buy BTC: full cost + fee', () => {
  const e = estimateOrder({ asset: btc, quote: quotes['BTC/USD'], q2u: 1, side: 'BUY', type: 'MARKET', quantity: 0.5, leverage: 5, feeBps: 10 });
  expect(e.price).toBe(100010);
  expect(e.margin).toBeCloseTo(50005); // spot ignores leverage
  expect(e.fee).toBeCloseTo(50.005);
});

test('USD/JPY short 100k at 20x needs 5,000 USD margin', () => {
  const e = estimateOrder({ asset: jpy, quote: quotes['USD/JPY'], q2u: 1 / 150, side: 'SELL', type: 'MARKET', quantity: 100000, leverage: 20, feeBps: 10 });
  expect(e.margin).toBeCloseTo((100000 * 149.99) / 150 / 20, 2);
});

test('closing order locks no margin; non-marketable limit uses limit price', () => {
  const pos = { side: 'LONG', quantity: 1, avgEntryPrice: 90000 };
  const close = estimateOrder({ asset: btc, quote: quotes['BTC/USD'], q2u: 1, side: 'SELL', type: 'MARKET', quantity: 1, leverage: 1, feeBps: 10, position: pos });
  expect(close.margin).toBe(0);
  expect(close.reduceQty).toBe(1);
  const lim = estimateOrder({ asset: btc, quote: quotes['BTC/USD'], q2u: 1, side: 'BUY', type: 'LIMIT', limitPrice: 95000, quantity: 1, leverage: 1, feeBps: 10 });
  expect(lim.price).toBe(95000);
  expect(lim.marketable).toBe(false);
});

test('validation messages', () => {
  const base = { asset: btc, quote: quotes['BTC/USD'], side: 'BUY', type: 'MARKET', leverage: 1 };
  expect(validateOrder({ ...base, quantity: 0.00015 }).quantity).toMatch(/multiple/);
  expect(validateOrder({ ...base, side: 'SELL', quantity: 1 }).quantity).toMatch(/short/);
  expect(validateOrder({ ...base, quantity: 1, stopLoss: 100500 }).stopLoss).toMatch(/below/);
  expect(validateOrder({ ...base, type: 'LIMIT', limitPrice: 100.005, quantity: 1 }).limitPrice).toMatch(/multiple/);
  const est = { openQty: 1, total: 100100 };
  expect(validateOrder({ ...base, quantity: 1, estimate: est, freeMargin: 50000 }).funds).toMatch(/free margin/);
  expect(Object.keys(validateOrder({ ...base, quantity: 1, estimate: est, freeMargin: 200000 }))).toEqual([]);
});

test('unrealised P&L and step check', () => {
  expect(unrealizedPnl({ side: 'LONG', quantity: 1, avgEntryPrice: 90000 }, quotes['BTC/USD'], 1)).toBe(9990);
  expect(unrealizedPnl({ side: 'SHORT', quantity: 100000, avgEntryPrice: 151 }, quotes['USD/JPY'], 1 / 150)).toBeCloseTo((151 - 150.01) * 100000 / 150);
  expect(isMultipleOf(0.3, 0.1)).toBe(true);
});
