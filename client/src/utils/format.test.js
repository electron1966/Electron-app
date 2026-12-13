import { test, expect } from 'vitest';
import { money, price, qty, pct, tone, decimalsOf, timeAgo } from './format.js';

test('money normalises negative zero', () => {
  expect(money(-0)).toBe('$0.00');
  expect(money(-0.001)).toBe('$0.00');
  expect(money(-0.001, { sign: true })).toBe('$0.00');
  expect(money(1234.5)).toBe('$1,234.50');
  expect(money(-12.3)).toBe('-$12.30');
  expect(money(5, { sign: true })).toBe('+$5.00');
  expect(money(null)).toBe('—');
  expect(money('abc')).toBe('—');
});

test('price / qty / pct', () => {
  expect(price(1.086421, 5)).toBe('1.08642');
  expect(price(96500, 2)).toBe('96,500.00');
  expect(qty(0.5)).toBe('0.5');
  expect(qty(10000)).toBe('10,000');
  expect(pct(1.234)).toBe('+1.23%');
  expect(pct(-0.0001)).toBe('0.00%');
  expect(pct(-2)).toBe('-2.00%');
});

test('tone + decimals + timeAgo', () => {
  expect(tone(1)).toBe('text-up');
  expect(tone(-1)).toBe('text-down');
  expect(tone(0)).toBe('text-muted');
  expect(decimalsOf(0.0001)).toBe(4);
  expect(decimalsOf(1e-8)).toBe(8);
  expect(decimalsOf(1000)).toBe(0);
  expect(timeAgo(new Date(Date.now() - 90_000))).toBe('1m ago');
});
