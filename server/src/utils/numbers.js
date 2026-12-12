/** Small numeric helpers shared by market data and the signal engine. */

export const clamp = (x, lo = -1, hi = 1) => Math.min(hi, Math.max(lo, x));

/** Round a price to the asset's tick size and display precision. */
export function roundToTick(price, tickSize, precision) {
  if (price === null || price === undefined || !Number.isFinite(price)) return null;
  const tick = Number(tickSize);
  const rounded = tick > 0 ? Math.round(price / tick) * tick : price;
  return Number(rounded.toFixed(precision));
}

/** Convert a mysql2 DECIMAL string (or null) to a JS number (or null). */
export const num = (v) => (v === null || v === undefined ? null : Number(v));

/** Seconds per bar for each supported timeframe. */
export const TIMEFRAME_SECONDS = Object.freeze({ '1m': 60, '5m': 300, '1h': 3600, '1D': 86400 });
export const TIMEFRAMES = Object.freeze(Object.keys(TIMEFRAME_SECONDS));

/** Start (unix seconds, UTC) of the bar containing `tsSec`. 1D bars start at UTC midnight. */
export const bucketStart = (tsSec, timeframe) => {
  const step = TIMEFRAME_SECONDS[timeframe];
  return Math.floor(tsSec / step) * step;
};

/** Box–Muller standard normal. */
export function randNormal(rand = Math.random) {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** URL-safe symbol <-> canonical symbol: 'BTC-USD' <-> 'BTC/USD'. */
export const toUrlSymbol = (symbol) => symbol.replace('/', '-');
export const fromUrlSymbol = (s) => String(s).toUpperCase().replace(/[-_]/, '/');
