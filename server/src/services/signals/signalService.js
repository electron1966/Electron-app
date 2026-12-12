/**
 * AI signal service: generate (rules → optional LLM review → guardrails →
 * persist), list, fetch, and a background job that expires signals and
 * marks them HIT_TP / HIT_SL as the live price moves.
 */
import { config } from '../../config/env.js';
import { pool, query, queryOne } from '../../db/pool.js';
import { marketService } from '../market/marketService.js';
import { scoreSignal, MIN_CANDLES } from './scoring.js';
import { llmEnabled, reviewSignal, describeLlmError } from './llmReview.js';
import { mergeReview } from './merge.js';
import { TIMEFRAME_SECONDS, num, toUrlSymbol } from '../../utils/numbers.js';
import { notFound, unprocessable } from '../../utils/errors.js';

const CANDLES_FOR_ANALYSIS = 300;
const LIFETIME_BARS = 30;

/** Re-use a fresh signal instead of re-running analysis (saves LLM calls). */
const DEDUPE_SECONDS = { '1m': 30, '5m': 120, '1h': 600, '1D': 3600 };

const ttlMinutes = (tf) => Math.min(config.signals.ttlMinutes, (TIMEFRAME_SECONDS[tf] * LIFETIME_BARS) / 60);

function toApi(row) {
  return {
    id: Number(row.id),
    symbol: row.symbol,
    urlSymbol: toUrlSymbol(row.symbol),
    assetType: row.asset_type,
    timeframe: row.timeframe,
    direction: row.direction,
    confidence: Number(row.confidence),
    priceAtSignal: num(row.price_at_signal),
    entryLow: num(row.entry_low),
    entryHigh: num(row.entry_high),
    stopLoss: num(row.stop_loss),
    takeProfit1: num(row.take_profit_1),
    takeProfit2: num(row.take_profit_2),
    riskReward: num(row.risk_reward),
    score: num(row.score),
    indicators: typeof row.indicators === 'string' ? JSON.parse(row.indicators) : row.indicators,
    rationale: row.rationale,
    engine: row.engine,
    model: row.model,
    candlesUsed: Number(row.candles_used),
    status: row.status,
    requestedBy: row.requested_by === null ? null : Number(row.requested_by),
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

const SELECT_SIGNAL = `
  SELECT s.*, a.symbol, a.asset_type
    FROM ai_signals s JOIN assets a ON a.id = s.asset_id`;

/**
 * Analyse the latest candles and persist a signal.
 * @returns { signal, reused, meta: { llm: { used, reason? } } }
 */
export async function generateSignal({ symbol, timeframe, userId, force = false }) {
  const asset = marketService.getAsset(symbol);
  if (!asset) throw notFound(`Unknown symbol ${symbol}`);

  if (!force) {
    const recent = await queryOne(
      `${SELECT_SIGNAL}
        WHERE s.asset_id = ? AND s.timeframe = ? AND s.status = 'ACTIVE'
          AND s.created_at >= UTC_TIMESTAMP() - INTERVAL ? SECOND
        ORDER BY s.id DESC LIMIT 1`,
      [asset.id, timeframe, DEDUPE_SECONDS[timeframe]]
    );
    if (recent) return { signal: toApi(recent), reused: true, meta: { llm: { used: recent.engine !== 'RULES' } } };
  }

  const candles = await marketService.getCandles(asset.id, timeframe, { limit: CANDLES_FOR_ANALYSIS });
  if (candles.length < MIN_CANDLES) {
    throw unprocessable('INSUFFICIENT_DATA', `Not enough ${timeframe} history for ${asset.symbol}`, {
      required: MIN_CANDLES,
      available: candles.length,
    });
  }
  const price = marketService.getQuote(asset.id)?.price ?? candles[candles.length - 1].close;
  const rules = scoreSignal(candles, asset, price);

  let result = rules;
  let engine = 'RULES';
  let model = null;
  const llm = { used: false };
  if (llmEnabled()) {
    try {
      const review = await reviewSignal({ asset, timeframe, candles, rules });
      result = mergeReview(rules, review);
      engine = 'HYBRID';
      model = review.model;
      llm.used = true;
      llm.agreed = review.direction === rules.direction;
    } catch (err) {
      llm.reason = describeLlmError(err);
      console.warn(`[signals] LLM review skipped for ${asset.symbol} ${timeframe}: ${llm.reason}`);
    }
  } else {
    llm.reason = config.signals.engine === 'rules' ? 'AI_SIGNAL_ENGINE=rules' : 'ANTHROPIC_API_KEY not set';
  }

  const expiresAt = new Date(Date.now() + ttlMinutes(timeframe) * 60_000);
  const [res] = await pool.execute(
    `INSERT INTO ai_signals
       (asset_id, requested_by, timeframe, direction, confidence, price_at_signal,
        entry_low, entry_high, stop_loss, take_profit_1, take_profit_2, risk_reward,
        score, indicators, rationale, engine, model, candles_used, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      asset.id,
      userId ?? null,
      timeframe,
      result.direction,
      result.confidence,
      result.priceAtSignal,
      result.entryLow,
      result.entryHigh,
      result.stopLoss,
      result.takeProfit1,
      result.takeProfit2,
      result.riskReward,
      result.score,
      JSON.stringify(result.indicators),
      result.rationale,
      engine,
      model,
      candles.length,
      expiresAt,
    ]
  );
  const row = await queryOne(`${SELECT_SIGNAL} WHERE s.id = ?`, [res.insertId]);
  return { signal: toApi(row), reused: false, meta: { llm } };
}

export async function listSignals({ symbol, timeframe, direction, status, mine, userId, limit = 20, beforeId }) {
  const where = [];
  const params = [];
  if (symbol) {
    const asset = marketService.getAsset(symbol);
    if (!asset) throw notFound(`Unknown symbol ${symbol}`);
    where.push('s.asset_id = ?');
    params.push(asset.id);
  }
  const filters = [
    [timeframe, 's.timeframe = ?', timeframe],
    [direction, 's.direction = ?', direction],
    [status, 's.status = ?', status],
    [mine, 's.requested_by = ?', userId],
    [beforeId, 's.id < ?', beforeId],
  ];
  for (const [enabled, clause, value] of filters) {
    if (!enabled) continue;
    where.push(clause);
    params.push(value);
  }
  params.push(limit + 1);

  const [rows] = await pool.query(
    `${SELECT_SIGNAL} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY s.id DESC LIMIT ?`,
    params
  );
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit).map(toApi);
  return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
}

export async function getSignal(id) {
  const row = await queryOne(`${SELECT_SIGNAL} WHERE s.id = ?`, [id]);
  if (!row) throw notFound('Signal not found');
  return toApi(row);
}

/**
 * Expire old signals and resolve active BUY/SELL signals against the live
 * price: first touch of the stop → HIT_SL, of take-profit 1 → HIT_TP.
 */
export async function updateSignalStatuses() {
  await query("UPDATE ai_signals SET status = 'EXPIRED' WHERE status = 'ACTIVE' AND expires_at <= UTC_TIMESTAMP()");
  const active = await query(
    `SELECT id, asset_id, direction, stop_loss, take_profit_1 FROM ai_signals
      WHERE status = 'ACTIVE' AND direction IN ('BUY', 'SELL')`
  );
  for (const s of active) {
    const q = marketService.getQuote(Number(s.asset_id));
    if (!q) continue;
    const sl = num(s.stop_loss);
    const tp = num(s.take_profit_1);
    // Longs exit at the bid, shorts at the ask.
    let status = null;
    if (s.direction === 'BUY') status = q.bid <= sl ? 'HIT_SL' : q.bid >= tp ? 'HIT_TP' : null;
    else status = q.ask >= sl ? 'HIT_SL' : q.ask <= tp ? 'HIT_TP' : null;
    if (status) await query("UPDATE ai_signals SET status = ? WHERE id = ? AND status = 'ACTIVE'", [status, s.id]);
  }
}

let timer = null;
export function startSignalMaintenance(intervalMs = 15_000) {
  if (timer) return;
  timer = setInterval(() => updateSignalStatuses().catch((e) => console.warn('[signals]', e.message)), intervalMs);
  timer.unref?.();
}
export function stopSignalMaintenance() {
  clearInterval(timer);
  timer = null;
}
