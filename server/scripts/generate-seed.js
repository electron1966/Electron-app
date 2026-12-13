#!/usr/bin/env node
/**
 * Generates server/db/seed.sql deterministically.
 *
 *   npm run seed:generate
 *
 * Writes reference data (assets, demo user, wallet, watchlist) plus realistic
 * sample OHLCV candles for every asset in four timeframes. The candles are
 * produced by a seeded geometric-Brownian-motion walk with slow trend regimes
 * and volume clustering, so indicators (RSI, MACD, EMA crosses) have something
 * interesting to react to.
 *
 * Candle timestamps are NOT hard-coded: each row stores a bar *offset* and the
 * SQL computes open_time relative to NOW() at seed time, so a fresh seed always
 * ends at the current bar no matter when you run it.
 *
 * The output is the sample dataset only – these are NOT real historical prices.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import bcrypt from 'bcryptjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(__dirname, '../db/seed.sql');

// ---------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------
// price: the "current" close the series ends at (sample values, not live quotes)
// vol:   annualised volatility used for both the seed and the live simulator
// vol24: typical 24h base volume (coins for crypto, tick-volume for FX)
const ASSETS = [
  { symbol: 'BTC/USD', type: 'CRYPTO', base: 'BTC', quote: 'USD', name: 'Bitcoin / US Dollar',
    pp: 2, qp: 5, pip: '0.01', tick: '0.01', step: '0.00001', min: '0.00010', max: '100',
    contract: 1, lev: 1, spread: '8.00', vol: 0.55, price: 96500, vol24: 18000,
    binance: 'BTCUSDT', cg: 'bitcoin', fx: null, sort: 10 },
  { symbol: 'ETH/USD', type: 'CRYPTO', base: 'ETH', quote: 'USD', name: 'Ethereum / US Dollar',
    pp: 2, qp: 4, pip: '0.01', tick: '0.01', step: '0.0001', min: '0.0010', max: '2000',
    contract: 1, lev: 1, spread: '0.60', vol: 0.70, price: 3450, vol24: 260000,
    binance: 'ETHUSDT', cg: 'ethereum', fx: null, sort: 20 },
  { symbol: 'SOL/USD', type: 'CRYPTO', base: 'SOL', quote: 'USD', name: 'Solana / US Dollar',
    pp: 3, qp: 2, pip: '0.001', tick: '0.001', step: '0.01', min: '0.05', max: '50000',
    contract: 1, lev: 1, spread: '0.050', vol: 0.75, price: 192.4, vol24: 2400000,
    binance: 'SOLUSDT', cg: 'solana', fx: null, sort: 30 },
  { symbol: 'EUR/USD', type: 'FOREX', base: 'EUR', quote: 'USD', name: 'Euro / US Dollar',
    pp: 5, qp: 0, pip: '0.0001', tick: '0.00001', step: '1', min: '1000', max: '10000000',
    contract: 100000, lev: 30, spread: '0.00008', vol: 0.07, price: 1.0864, vol24: 140000,
    binance: null, cg: null, fx: 'EUR/USD', sort: 110 },
  { symbol: 'GBP/USD', type: 'FOREX', base: 'GBP', quote: 'USD', name: 'British Pound / US Dollar',
    pp: 5, qp: 0, pip: '0.0001', tick: '0.00001', step: '1', min: '1000', max: '10000000',
    contract: 100000, lev: 30, spread: '0.00012', vol: 0.08, price: 1.2712, vol24: 110000,
    binance: null, cg: null, fx: 'GBP/USD', sort: 120 },
  { symbol: 'USD/JPY', type: 'FOREX', base: 'USD', quote: 'JPY', name: 'US Dollar / Japanese Yen',
    pp: 3, qp: 0, pip: '0.01', tick: '0.001', step: '1', min: '1000', max: '10000000',
    contract: 100000, lev: 30, spread: '0.012', vol: 0.10, price: 151.37, vol24: 125000,
    binance: null, cg: null, fx: 'USD/JPY', sort: 130 },
];

// Bars per timeframe kept in the seed (enough for 200-period EMAs + warm-up)
const TIMEFRAMES = [
  { tf: '1m', seconds: 60, bars: 300 },
  { tf: '5m', seconds: 300, bars: 300 },
  { tf: '1h', seconds: 3600, bars: 300 },
  { tf: '1D', seconds: 86400, bars: 365 },
];

const DEMO_USER = {
  email: 'demo@tradesignal.local',
  password: 'Demo@12345',
  name: 'Demo Trader',
  startingBalance: '100000.00000000',
};

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32) + Box–Muller normal
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function normal(rand) {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}
function hashSeed(str) {
  let h = 2166136261;
  for (const ch of str) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

const SECONDS_PER_YEAR = 365 * 24 * 3600;
const round = (x, dp) => Number(x).toFixed(dp);

/**
 * Build `bars` candles that END at `endPrice`. We walk backwards in log-space
 * (so the newest close equals the asset's reference price), then emit the bars
 * oldest → newest with open = previous close.
 */
function buildSeries(asset, { tf, seconds, bars }) {
  const rand = mulberry32(hashSeed(`${asset.symbol}|${tf}`));
  const sigma = asset.vol * Math.sqrt(seconds / SECONDS_PER_YEAR); // per-bar stdev of log return

  // Trend regimes: slow sine drift + a random phase, so the series has
  // up-trends, down-trends and ranges instead of pure noise.
  // Amplitude is scaled so one half-cycle moves price ~0.4 sigma*sqrt(bars),
  // i.e. a visible trend without compounding into absurd ranges.
  const phase = rand() * Math.PI * 2;
  const cycles = 2 + rand() * 2.5;
  const halfCycleBars = bars / (cycles * 2);
  const driftAmp = (0.4 * sigma * Math.sqrt(bars)) / (halfCycleBars * (2 / Math.PI));

  // Volatility clustering (GARCH-ish multiplier, long-run mean ≈ 1)
  let volMult = 1;

  // 1. Draw log returns (trend regime + clustered noise).
  const rets = new Array(bars);
  for (let i = 0; i < bars; i++) {
    volMult = 0.94 * volMult + 0.06 * (0.45 + 0.8 * rand()) + (rand() < 0.02 ? 0.35 : 0);
    const drift = driftAmp * Math.sin(phase + (i / bars) * cycles * Math.PI * 2);
    rets[i] = drift + sigma * volMult * normal(rand);
  }
  // 2. Re-centre so the whole window's net move is a modest, random amount
  //    (|net| ≲ 0.3 sigma*sqrt(bars)) instead of whatever the walk wandered to.
  const targetNet = (rand() - 0.5) * 0.6 * sigma * Math.sqrt(bars);
  const shift = (targetNet - rets.reduce((s, r) => s + r, 0)) / bars;
  for (let i = 0; i < bars; i++) rets[i] += shift;

  // 3. Walk backwards from the reference price so the newest close equals it.
  const closes = new Array(bars);
  closes[bars - 1] = asset.price;
  for (let i = bars - 1; i > 0; i--) closes[i - 1] = closes[i] / Math.exp(rets[i]);

  const perBarVolume = (asset.vol24 * seconds) / 86400;
  const out = [];
  let prevClose = closes[0] / Math.exp(rets[0]);
  for (let i = 0; i < bars; i++) {
    const open = prevClose;
    const close = closes[i];
    const wickScale = sigma * (0.1 + 0.45 * rand());
    const high = Math.max(open, close) * (1 + Math.abs(normal(rand)) * wickScale);
    const low = Math.min(open, close) * (1 - Math.abs(normal(rand)) * wickScale);
    // Volume rises with the size of the move (|return| / sigma) and has a lognormal base.
    const moveFactor = 1 + Math.min(4, Math.abs(rets[i]) / sigma) * 0.6;
    const volume = perBarVolume * moveFactor * Math.exp(0.35 * normal(rand));
    out.push({
      offset: bars - 1 - i, // 0 = current (newest) bar
      o: round(open, asset.pp + 2),
      h: round(high, asset.pp + 2),
      l: round(low, asset.pp + 2),
      c: round(close, asset.pp + 2),
      v: round(volume, asset.type === 'FOREX' ? 0 : 4),
    });
    prevClose = close;
  }
  // Guarantee OHLC consistency after rounding (CHECK constraint in schema)
  for (const k of out) {
    const nums = [k.o, k.h, k.l, k.c].map(Number);
    k.h = round(Math.max(...nums), asset.pp + 2);
    k.l = round(Math.min(...nums), asset.pp + 2);
  }
  return out;
}

// ---------------------------------------------------------------------------
// SQL emit
// ---------------------------------------------------------------------------
const q = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);

const lines = [];
const emit = (s = '') => lines.push(s);

emit('-- ════════════════════════════════════════════════════════════════════');
emit('-- TradeSignal AI – seed data');
emit('-- GENERATED by scripts/generate-seed.js — edit that script, not this file.');
emit('--');
emit('-- Idempotent: safe to run more than once. Existing users, wallets and');
emit('-- candles are left untouched (no balances are reset).');
emit('--');
emit('-- Candles are SAMPLE data from a seeded random walk, not real market history.');
emit('-- Their timestamps are computed from NOW() so the newest bar is current.');
emit(`-- Demo login: ${DEMO_USER.email} / ${DEMO_USER.password}`);
emit('-- ════════════════════════════════════════════════════════════════════');
emit();
emit('SET NAMES utf8mb4;');
emit("SET time_zone = '+00:00';");
emit();

// --- assets ---
emit('-- ─── Assets ────────────────────────────────────────────────────────');
emit('INSERT INTO assets');
emit('  (symbol, asset_type, base_currency, quote_currency, display_name, price_precision, qty_precision,');
emit('   pip_size, tick_size, qty_step, min_qty, max_qty, contract_size, max_leverage, default_spread,');
emit('   sim_volatility, binance_symbol, coingecko_id, fx_symbol, is_active, sort_order)');
emit('VALUES');
emit(
  ASSETS.map(
    (a) =>
      `  (${q(a.symbol)}, ${q(a.type)}, ${q(a.base)}, ${q(a.quote)}, ${q(a.name)}, ${a.pp}, ${a.qp},\n` +
      `   ${a.pip}, ${a.tick}, ${a.step}, ${a.min}, ${a.max}, ${a.contract}, ${a.lev}, ${a.spread},\n` +
      `   ${a.vol}, ${q(a.binance)}, ${q(a.cg)}, ${q(a.fx)}, 1, ${a.sort})`
  ).join(',\n')
);
// Refresh reference fields on re-seed, but never touch ids.
emit('AS new_row');
emit('ON DUPLICATE KEY UPDATE');
emit('  display_name = new_row.display_name, price_precision = new_row.price_precision,');
emit('  qty_precision = new_row.qty_precision, pip_size = new_row.pip_size, tick_size = new_row.tick_size,');
emit('  qty_step = new_row.qty_step, min_qty = new_row.min_qty, max_qty = new_row.max_qty,');
emit('  contract_size = new_row.contract_size, max_leverage = new_row.max_leverage,');
emit('  default_spread = new_row.default_spread, sim_volatility = new_row.sim_volatility,');
emit('  binance_symbol = new_row.binance_symbol, coingecko_id = new_row.coingecko_id,');
emit('  fx_symbol = new_row.fx_symbol, sort_order = new_row.sort_order;');
emit();

// --- demo user ---
const hash = bcrypt.hashSync(DEMO_USER.password, 12);
emit('-- ─── Demo user (password hash is bcrypt, cost 12) ──────────────────');
emit('INSERT INTO users (email, password_hash, display_name, role)');
emit(`VALUES (${q(DEMO_USER.email)}, ${q(hash)}, ${q(DEMO_USER.name)}, 'USER')`);
emit('ON DUPLICATE KEY UPDATE id = id;');
emit();
emit(`SET @demo_user_id = (SELECT id FROM users WHERE email = ${q(DEMO_USER.email)});`);
emit();

emit('-- ─── Demo wallet + opening deposit (only if the wallet is new) ─────');
emit('INSERT INTO wallets (user_id, currency, balance, reserved)');
emit(`VALUES (@demo_user_id, 'USD', ${DEMO_USER.startingBalance}, 0)`);
emit('ON DUPLICATE KEY UPDATE id = id;');
emit("SET @demo_wallet_id = (SELECT id FROM wallets WHERE user_id = @demo_user_id AND currency = 'USD');");
emit('INSERT INTO wallet_transactions');
emit('  (wallet_id, user_id, tx_type, amount, balance_after, reserved_after, reference_type, note)');
emit(`SELECT @demo_wallet_id, @demo_user_id, 'DEPOSIT', ${DEMO_USER.startingBalance}, ${DEMO_USER.startingBalance}, 0,`);
emit("       'SEED', 'Opening paper-trading balance'");
emit('FROM DUAL');
emit('WHERE NOT EXISTS (SELECT 1 FROM wallet_transactions');
emit("                  WHERE wallet_id = @demo_wallet_id AND reference_type = 'SEED');");
emit();

emit('-- ─── Demo watchlist ─────────────────────────────────────────────────');
emit('INSERT INTO watchlist_items (user_id, asset_id, sort_order)');
emit('SELECT @demo_user_id, id, sort_order FROM assets');
emit("WHERE symbol IN ('BTC/USD', 'ETH/USD', 'EUR/USD', 'USD/JPY')");
emit('ON DUPLICATE KEY UPDATE user_id = user_id;  -- keep the user\'s own ordering');
emit();

// --- candles ---
emit('-- ─── Sample OHLCV candles ───────────────────────────────────────────');
emit('-- Staged with a bar offset (0 = current bar), then converted to absolute');
emit('-- UTC open times aligned to each timeframe boundary.');
emit('DROP TEMPORARY TABLE IF EXISTS seed_candles;');
emit('CREATE TEMPORARY TABLE seed_candles (');
emit('  symbol    VARCHAR(20)    NOT NULL,');
emit("  timeframe ENUM('1m','5m','1h','1D') NOT NULL,");
emit('  bar       INT UNSIGNED   NOT NULL,');
emit('  o DECIMAL(24,10) NOT NULL, h DECIMAL(24,10) NOT NULL,');
emit('  l DECIMAL(24,10) NOT NULL, c DECIMAL(24,10) NOT NULL,');
emit('  v DECIMAL(28,8)  NOT NULL');
emit(') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;');
emit();

let rowCount = 0;
for (const asset of ASSETS) {
  for (const tfDef of TIMEFRAMES) {
    const series = buildSeries(asset, tfDef);
    rowCount += series.length;
    emit(`-- ${asset.symbol} ${tfDef.tf} (${series.length} bars)`);
    // Chunk to keep individual statements well under max_allowed_packet.
    for (let i = 0; i < series.length; i += 150) {
      const chunk = series.slice(i, i + 150);
      emit('INSERT INTO seed_candles (symbol, timeframe, bar, o, h, l, c, v) VALUES');
      emit(
        chunk
          .map((k) => `(${q(asset.symbol)},'${tfDef.tf}',${k.offset},${k.o},${k.h},${k.l},${k.c},${k.v})`)
          .join(',\n') + ';'
      );
    }
  }
}
emit();
emit('SET @now_s = UNIX_TIMESTAMP();');
emit('INSERT INTO market_candles (asset_id, timeframe, open_time, open, high, low, close, volume, source)');
emit('SELECT a.id, s.timeframe,');
emit('       FROM_UNIXTIME((@now_s - MOD(@now_s, tf.step)) - s.bar * tf.step),');
emit("       s.o, s.h, s.l, s.c, s.v, 'SEED'");
emit('FROM seed_candles s');
emit('JOIN assets a ON a.symbol = s.symbol');
emit("JOIN (SELECT '1m' AS timeframe, 60 AS step");
emit("      UNION ALL SELECT '5m', 300");
emit("      UNION ALL SELECT '1h', 3600");
emit("      UNION ALL SELECT '1D', 86400) tf ON tf.timeframe = s.timeframe");
emit('-- Keep any candles already present (e.g. live/simulated data) untouched.');
emit('ON DUPLICATE KEY UPDATE open_time = market_candles.open_time;');
emit();
emit('DROP TEMPORARY TABLE IF EXISTS seed_candles;');
emit();

writeFileSync(OUT, lines.join('\n') + '\n');
console.log(`Wrote ${path.relative(process.cwd(), OUT)}: ${ASSETS.length} assets, ${rowCount} candles.`);
