/**
 * Built-in market simulator used when no live provider is configured or
 * reachable. Prices follow geometric Brownian motion with each asset's
 * annualised volatility; historical gaps are filled with a Brownian bridge
 * so every timeframe lands on the same current price.
 *
 * Simulated data is labelled source = 'SIMULATOR' everywhere (DB + API).
 */
import { randNormal, TIMEFRAME_SECONDS } from '../../utils/numbers.js';

const SECONDS_PER_YEAR = 365 * 24 * 3600;

/** One GBM step of `dtSec` seconds. */
export function simulateStep(price, annualVol, dtSec, rand = Math.random) {
  const sigma = annualVol * Math.sqrt(dtSec / SECONDS_PER_YEAR);
  return price * Math.exp(-0.5 * sigma * sigma + sigma * randNormal(rand));
}

/** Random volume for an interval: lognormal around the expected amount. */
export function simulateVolume(volumePerSec, dtSec, rand = Math.random) {
  if (!(volumePerSec > 0)) return 0;
  return volumePerSec * dtSec * Math.exp(0.5 * randNormal(rand) - 0.125);
}

/** Bid/ask around a mid using the asset's typical spread (lightly jittered). */
export function simulateSpread(mid, typicalSpread, rand = Math.random) {
  const spread = typicalSpread * (0.8 + 0.5 * rand());
  return { bid: mid - spread / 2, ask: mid + spread / 2 };
}

/**
 * Generate `count` bars starting at `startTime` (unix s, bar-aligned) whose
 * path starts at `fromClose` and whose last close equals `toClose`.
 * @returns [{ time, open, high, low, close, volume }]
 */
export function bridgeBars({ fromClose, toClose, startTime, count, timeframe, annualVol, volumePerSec, rand = Math.random }) {
  if (count <= 0) return [];
  const step = TIMEFRAME_SECONDS[timeframe];
  const sigma = annualVol * Math.sqrt(step / SECONDS_PER_YEAR);

  const rets = Array.from({ length: count }, () => sigma * randNormal(rand));
  const target = Math.log(toClose / fromClose);
  const shift = (target - rets.reduce((s, r) => s + r, 0)) / count;

  const bars = [];
  let prev = fromClose;
  for (let i = 0; i < count; i++) {
    const close = prev * Math.exp(rets[i] + shift);
    const wick = sigma * (0.1 + 0.45 * rand());
    const high = Math.max(prev, close) * (1 + Math.abs(randNormal(rand)) * wick);
    const low = Math.min(prev, close) * (1 - Math.abs(randNormal(rand)) * wick);
    bars.push({
      time: startTime + i * step,
      open: prev,
      high,
      low,
      close,
      volume: simulateVolume(volumePerSec, step, rand),
    });
    prev = close;
  }
  return bars;
}

/** A plausible "price now" after a gap of `gapSec` since `lastPrice`. */
export function driftPrice(lastPrice, annualVol, gapSec, rand = Math.random) {
  if (gapSec <= 0) return lastPrice;
  // Cap the move at ±2 sigma so a long downtime doesn't produce wild jumps.
  const sigma = annualVol * Math.sqrt(gapSec / SECONDS_PER_YEAR);
  const z = Math.max(-2, Math.min(2, randNormal(rand)));
  return lastPrice * Math.exp(sigma * z);
}
