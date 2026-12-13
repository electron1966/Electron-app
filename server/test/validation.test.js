import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderSchema, checkOrderRules } from '../src/services/trading/validation.js';

const btc = { symbol: 'BTC/USD', qtyStep: 0.0001, minQty: 0.0001, maxQty: 100, tickSize: 0.01, pricePrecision: 2, maxLeverage: 1 };
const eur = { symbol: 'EUR/USD', qtyStep: 1000, minQty: 1000, maxQty: 10_000_000, tickSize: 0.00001, pricePrecision: 5, maxLeverage: 30 };
const parse = (o) => orderSchema.parse(o);
const code = (fn) => {
  try {
    fn();
  } catch (e) {
    return e.code;
  }
  return null;
};

test('schema: symbols normalised, LIMIT needs a price, MARKET must not have one', () => {
  assert.equal(parse({ symbol: 'btc-usd', side: 'BUY', type: 'MARKET', quantity: 1 }).symbol, 'BTC/USD');
  assert.equal(orderSchema.safeParse({ symbol: 'BTC-USD', side: 'BUY', type: 'LIMIT', quantity: 1 }).success, false);
  assert.equal(orderSchema.safeParse({ symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: 1, limitPrice: 5 }).success, false);
  assert.equal(orderSchema.safeParse({ symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: 1, extra: 1 }).success, false);
  assert.equal(orderSchema.safeParse({ symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: -1 }).success, false);
});

test('quantity step and limits', () => {
  assert.equal(code(() => checkOrderRules(btc, parse({ symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: 0.00015 }))), 'INVALID_QUANTITY');
  assert.equal(code(() => checkOrderRules(btc, parse({ symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: 101 }))), 'INVALID_QUANTITY');
  assert.equal(code(() => checkOrderRules(eur, parse({ symbol: 'EUR-USD', side: 'BUY', type: 'MARKET', quantity: 1500 }))), 'INVALID_QUANTITY');
  assert.equal(code(() => checkOrderRules(btc, parse({ symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: 0.0003 }))), null);
  // Reduce-only (closing) orders skip the size rules.
  assert.equal(code(() => checkOrderRules(eur, parse({ symbol: 'EUR-USD', side: 'SELL', type: 'MARKET', quantity: 500 }), { reduceOnly: true })), null);
});

test('limit price must be on the tick', () => {
  assert.equal(code(() => checkOrderRules(btc, parse({ symbol: 'BTC-USD', side: 'BUY', type: 'LIMIT', quantity: 1, limitPrice: 100.005 }))), 'INVALID_PRICE');
  assert.equal(code(() => checkOrderRules(eur, parse({ symbol: 'EUR-USD', side: 'BUY', type: 'LIMIT', quantity: 1000, limitPrice: 1.08641 }))), null);
});

test('leverage: spot is 1x, forex defaults and caps', () => {
  assert.equal(checkOrderRules(btc, parse({ symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: 1 })).leverage, 1);
  assert.equal(code(() => checkOrderRules(btc, parse({ symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: 1, leverage: 2 }))), 'LEVERAGE_TOO_HIGH');
  assert.ok(checkOrderRules(eur, parse({ symbol: 'EUR-USD', side: 'BUY', type: 'MARKET', quantity: 1000 })).leverage <= 30);
  assert.equal(code(() => checkOrderRules(eur, parse({ symbol: 'EUR-USD', side: 'BUY', type: 'MARKET', quantity: 1000, leverage: 31 }))), 'LEVERAGE_TOO_HIGH');
});

test('SL/TP rounded to the tick, null preserved (clears)', () => {
  const r = checkOrderRules(eur, parse({ symbol: 'EUR-USD', side: 'BUY', type: 'MARKET', quantity: 1000, stopLoss: 1.0812345, takeProfit: null }));
  assert.equal(r.stopLoss, 1.08123);
  assert.equal(r.takeProfit, null);
});
