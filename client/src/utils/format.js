/**
 * Display formatting. All formatters accept null/undefined and return '—',
 * and normalise -0 so a zero sum never renders as "-$0.00".
 */
const DASH = '—';
const clean = (v) => {
  if (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) return null;
  const n = Number(v);
  return Object.is(n, -0) ? 0 : n;
};

const cache = new Map();
const nf = (opts) => {
  const key = JSON.stringify(opts);
  if (!cache.has(key)) cache.set(key, new Intl.NumberFormat('en-US', opts));
  return cache.get(key);
};

/** $1,234.56 (2 dp by default). */
export function money(v, { dp = 2, sign = false, currency = 'USD' } = {}) {
  let n = clean(v);
  if (n === null) return DASH;
  // Round first so a tiny negative (e.g. -0.001) doesn't display as "-$0.00".
  n = Number(n.toFixed(dp));
  if (Object.is(n, -0)) n = 0;
  const s = nf({ style: 'currency', currency, minimumFractionDigits: dp, maximumFractionDigits: dp }).format(n);
  return sign && n > 0 ? `+${s}` : s;
}

/** Price with the asset's precision, e.g. 1.08642 or 96,500.25. */
export function price(v, precision = 2) {
  const n = clean(v);
  if (n === null) return DASH;
  return nf({ minimumFractionDigits: precision, maximumFractionDigits: precision }).format(n);
}

/** Quantity: up to `dp` decimals, trailing zeros dropped. */
export function qty(v, dp = 8) {
  const n = clean(v);
  if (n === null) return DASH;
  return nf({ minimumFractionDigits: 0, maximumFractionDigits: dp }).format(n);
}

/** +1.23% */
export function pct(v, { dp = 2, sign = true } = {}) {
  let n = clean(v);
  if (n === null) return DASH;
  n = Number(n.toFixed(dp));
  if (Object.is(n, -0)) n = 0;
  const s = `${nf({ minimumFractionDigits: dp, maximumFractionDigits: dp }).format(n)}%`;
  return sign && n > 0 ? `+${s}` : s;
}

/** Compact volume: 1.2K, 3.4M */
export function compact(v) {
  const n = clean(v);
  if (n === null) return DASH;
  return nf({ notation: 'compact', maximumFractionDigits: 2 }).format(n);
}

/** Tailwind text colour for a signed value. */
export const tone = (v) => {
  const n = clean(v);
  if (n === null || n === 0) return 'text-muted';
  return n > 0 ? 'text-up' : 'text-down';
};

export function dateTime(v) {
  if (!v) return DASH;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return DASH;
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function timeAgo(v, now = Date.now()) {
  if (!v) return DASH;
  const s = Math.round((now - new Date(v).getTime()) / 1000);
  if (s < 60) return `${Math.max(0, s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** Number of decimals in a step like 0.0001 → 4, 1000 → 0. */
export function decimalsOf(step) {
  const s = String(step);
  if (s.includes('e-')) return Number(s.split('e-')[1]);
  return s.includes('.') ? s.split('.')[1].length : 0;
}
