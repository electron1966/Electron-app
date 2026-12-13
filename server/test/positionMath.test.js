import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFill,
  splitFill,
  unrealizedPnl,
  marginFor,
  feeFor,
  isMultipleOf,
  protectionError,
  marginLevel,
} from '../src/services/trading/positionMath.js';

const base = { leverage: 1, quoteToUsd: 1, feeBps: 10, qtyDp: 5 };

test('isMultipleOf tolerates float noise', () => {
  assert.ok(isMultipleOf(0.3, 0.1));
  assert.ok(isMultipleOf(0.00012, 0.00001));
  assert.ok(!isMultipleOf(0.000125, 0.00001));
  assert.ok(isMultipleOf(15000, 1));
});

test('opening a spot long locks the full cost and charges a fee', () => {
  const r = applyFill(null, { ...base, side: 'BUY', qty: 0.5, price: 40000 });
  assert.equal(r.notionalUsd, 20000);
  assert.equal(r.fee, 20); // 10 bps
  assert.equal(r.marginLocked, 20000);
  assert.deepEqual(
    [r.position.side, r.position.quantity, r.position.avgEntryPrice, r.position.marginUsed, r.position.leverage],
    ['LONG', 0.5, 40000, 20000, 1]
  );
  assert.equal(r.realizedPnl, 0);
});

test('adding to a long averages the entry price', () => {
  const p1 = applyFill(null, { ...base, side: 'BUY', qty: 1, price: 100 }).position;
  const r = applyFill(p1, { ...base, side: 'BUY', qty: 3, price: 200 });
  assert.equal(r.position.quantity, 4);
  assert.equal(r.position.avgEntryPrice, 175);
  assert.equal(r.position.marginUsed, 700);
});

test('partial close realises P&L and releases margin pro rata', () => {
  const p = applyFill(null, { ...base, side: 'BUY', qty: 2, price: 100 }).position;
  const r = applyFill(p, { ...base, side: 'SELL', qty: 0.5, price: 120 });
  assert.equal(r.realizedPnl, 10);
  assert.equal(r.marginReleased, 50);
  assert.equal(r.position.quantity, 1.5);
  assert.equal(r.position.marginUsed, 150);
  assert.equal(r.position.avgEntryPrice, 100); // entry unchanged on reduce
  assert.equal(r.closedPosition, null);
});

test('full close leaves no position and records the closed one', () => {
  const p = applyFill(null, { ...base, side: 'BUY', qty: 1, price: 100 }).position;
  const r = applyFill(p, { ...base, side: 'SELL', qty: 1, price: 90 });
  assert.equal(r.position, null);
  assert.equal(r.realizedPnl, -10);
  assert.equal(r.closedPosition.realizedPnl, -10);
  assert.equal(r.marginReleased, 100);
});

test('leveraged forex short: margin, P&L and flip to long', () => {
  const fx = { leverage: 30, quoteToUsd: 1, feeBps: 0, qtyDp: 0 };
  const short = applyFill(null, { ...fx, side: 'SELL', qty: 100000, price: 1.1 });
  assert.equal(short.position.side, 'SHORT');
  assert.equal(short.marginLocked, marginFor(100000, 1.1, 1, 30)); // 3666.67
  close(short.marginLocked, 3666.66666667);
  close(unrealizedPnl(short.position, 1.09, 1), 1000); // price fell 100 pips → +$1,000

  const flip = applyFill(short.position, { ...fx, side: 'BUY', qty: 150000, price: 1.09 });
  assert.ok(flip.flipped);
  close(flip.realizedPnl, 1000);
  assert.equal(flip.position.side, 'LONG');
  assert.equal(flip.position.quantity, 50000);
  assert.equal(flip.position.avgEntryPrice, 1.09);
});

test('USD/JPY P&L converts from yen to dollars', () => {
  const usdjpy = { leverage: 30, quoteToUsd: 1 / 150, feeBps: 0, qtyDp: 0 };
  const p = applyFill(null, { ...usdjpy, side: 'BUY', qty: 100000, price: 150 }).position;
  // notional = 100,000 USD → margin 3,333.33
  close(p.marginUsed, 3333.33333333);
  // +1 yen on 100,000 units = 100,000 JPY ≈ $662.25 at 151
  close(unrealizedPnl(p, 151, 1 / 151), 662.25165563);
});

test('splitFill', () => {
  assert.deepEqual(splitFill(null, 'BUY', 2), { reduceQty: 0, openQty: 2 });
  assert.deepEqual(splitFill({ side: 'LONG', quantity: 1 }, 'BUY', 2), { reduceQty: 0, openQty: 2 });
  assert.deepEqual(splitFill({ side: 'LONG', quantity: 1 }, 'SELL', 3), { reduceQty: 1, openQty: 2 });
});

test('fee split across a flip sums to the total fee', () => {
  const p = applyFill(null, { leverage: 10, quoteToUsd: 1, feeBps: 10, qtyDp: 0, side: 'BUY', qty: 1000, price: 1 }).position;
  const r = applyFill({ ...p, feesPaid: 0 }, { leverage: 10, quoteToUsd: 1, feeBps: 10, qtyDp: 0, side: 'SELL', qty: 3000, price: 1 });
  assert.equal(r.fee, 3);
  close(r.closedPosition.feesPaid + r.position.feesPaid, 3);
});

test('protection levels must sit on the correct side of the price', () => {
  assert.equal(protectionError('BUY', 100, 95, 110), null);
  assert.match(protectionError('BUY', 100, 105, null), /below/);
  assert.match(protectionError('SELL', 100, null, 105), /below/);
  assert.equal(protectionError('SHORT', 100, 105, 90), null);
});

test('fees and margin level', () => {
  assert.equal(feeFor(12345.678, 10), 12.3456780);
  assert.equal(marginLevel(500, 1000), 50);
  assert.equal(marginLevel(500, 0), Infinity);
});

function close(a, b, tol = 1e-6) {
  assert.ok(Math.abs(a - b) <= tol, `expected ${a} ≈ ${b}`);
}
