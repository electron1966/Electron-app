/**
 * Technical indicators. Pure functions over arrays of numbers.
 * Every series function returns an array the same length as its input,
 * with `null` where there isn't enough data yet.
 */

export function sma(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** Exponential moving average, seeded with the SMA of the first `period` values. */
export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let prev = values.slice(0, period).reduce((s, v) => s + v, 0) / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Wilder's RSI. */
export function rsi(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  const value = () => (loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss));
  out[period] = value();
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = value();
  }
  return out;
}

/** MACD line, signal line and histogram. */
export function macd(closes, fast = 12, slow = 26, signalPeriod = 9) {
  const ef = ema(closes, fast);
  const es = ema(closes, slow);
  const line = closes.map((_, i) => (ef[i] !== null && es[i] !== null ? ef[i] - es[i] : null));
  const firstIdx = line.findIndex((v) => v !== null);
  const signal = new Array(closes.length).fill(null);
  if (firstIdx >= 0) {
    const sig = ema(line.slice(firstIdx), signalPeriod);
    sig.forEach((v, j) => (signal[firstIdx + j] = v));
  }
  const histogram = line.map((v, i) => (v !== null && signal[i] !== null ? v - signal[i] : null));
  return { line, signal, histogram };
}

/** Wilder's Average True Range. */
export function atr(highs, lows, closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  const tr = closes.map((c, i) =>
    i === 0
      ? highs[0] - lows[0]
      : Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]))
  );
  let prev = tr.slice(1, period + 1).reduce((s, v) => s + v, 0) / period;
  out[period] = prev;
  for (let i = period + 1; i < closes.length; i++) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

/** Bollinger Bands (population standard deviation). */
export function bollinger(closes, period = 20, mult = 2) {
  const mid = sma(closes, period);
  const upper = new Array(closes.length).fill(null);
  const lower = new Array(closes.length).fill(null);
  for (let i = period - 1; i < closes.length; i++) {
    const win = closes.slice(i - period + 1, i + 1);
    const sd = Math.sqrt(win.reduce((s, v) => s + (v - mid[i]) ** 2, 0) / period);
    upper[i] = mid[i] + mult * sd;
    lower[i] = mid[i] - mult * sd;
  }
  return { mid, upper, lower };
}

/** Rate of change over `period` bars, as a fraction (0.02 = +2%). */
export function roc(closes, period = 10) {
  return closes.map((c, i) => (i >= period ? c / closes[i - period] - 1 : null));
}

/** z-score of the last value against the `period` values before it. */
export function zScoreLast(values, period = 20) {
  if (values.length < period + 1) return null;
  const win = values.slice(-period - 1, -1);
  const mean = win.reduce((s, v) => s + v, 0) / period;
  const sd = Math.sqrt(win.reduce((s, v) => s + (v - mean) ** 2, 0) / period);
  return sd === 0 ? 0 : (values[values.length - 1] - mean) / sd;
}

/** Standard deviation of log returns over the last `period` bars. */
export function realizedVol(closes, period = 20, endIdx = closes.length - 1) {
  if (endIdx < period) return null;
  const rets = [];
  for (let i = endIdx - period + 1; i <= endIdx; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
  const mean = rets.reduce((s, v) => s + v, 0) / rets.length;
  return Math.sqrt(rets.reduce((s, v) => s + (v - mean) ** 2, 0) / rets.length);
}

export const last = (arr) => arr[arr.length - 1];
