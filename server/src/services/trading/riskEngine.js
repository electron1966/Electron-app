/**
 * Risk engine: a loop (every RISK_INTERVAL_MS) that
 *   1. fills resting LIMIT orders the market has crossed
 *      (buy when ask <= limit, sell when bid >= limit);
 *   2. closes positions whose stop-loss or take-profit was hit
 *      (longs are checked against the bid, shorts against the ask) –
 *      orders are tagged source STOP_LOSS / TAKE_PROFIT and fill at market,
 *      so a gap can fill worse than the trigger level, as on a real venue;
 *   3. stop-out: when an account's forex margin level
 *      (balance − cash in spot crypto + forex unrealised P&L) / forex margin
 *      falls below STOP_OUT_LEVEL_PCT, the losing-most forex position is
 *      closed (source SYSTEM), one per account per pass. Spot crypto is fully
 *      paid for, so it is never liquidated.
 *
 * Candidates are found with indexed SQL per asset; each action re-checks
 * its conditions under row locks inside the execution engine, so a stale
 * candidate is harmless.
 */
import { query } from '../../db/pool.js';
import { config } from '../../config/env.js';
import { marketService } from '../market/marketService.js';
import { fillOpenLimitOrder, closePosition, markPrice } from './executionEngine.js';
import { unrealizedPnl, marginLevel } from './positionMath.js';
import { quoteToUsd } from './fx.js';
import { emitAccount } from './events.js';

const RISK_INTERVAL_MS = 1000;
let timer = null;
let running = false;
const stats = { passes: 0, limitFills: 0, limitRejects: 0, protectionCloses: 0, stopOuts: 0, errors: 0, lastError: null };

const logError = (what, err) => {
  stats.errors++;
  stats.lastError = `${what}: ${err.code || err.message}`;
  // Expected while market data warms up or a price is stale; keep the log quiet.
  if (err.status !== 503) console.error(`[risk] ${what} failed:`, err.code || err.message);
};

async function matchLimitOrders(asset, quote) {
  const rows = await query(
    `SELECT id FROM orders
      WHERE asset_id = ? AND status = 'OPEN' AND order_type = 'LIMIT'
        AND ((side = 'BUY' AND limit_price >= ?) OR (side = 'SELL' AND limit_price <= ?))
      ORDER BY created_at, id
      LIMIT 200`,
    [asset.id, quote.ask, quote.bid]
  );
  for (const { id } of rows) {
    try {
      const outcome = await fillOpenLimitOrder(Number(id));
      if (outcome === 'FILLED') stats.limitFills++;
      if (outcome === 'REJECTED') stats.limitRejects++;
    } catch (err) {
      logError(`limit order ${id}`, err);
    }
  }
}

async function checkProtection(asset, quote) {
  const rows = await query(
    `SELECT id, user_id, side, stop_loss, take_profit FROM positions
      WHERE asset_id = ? AND status = 'OPEN'
        AND ((side = 'LONG'  AND (stop_loss >= ? OR take_profit <= ?))
          OR (side = 'SHORT' AND (stop_loss <= ? OR take_profit >= ?)))
      LIMIT 200`,
    [asset.id, quote.bid, quote.bid, quote.ask, quote.ask]
  );
  for (const r of rows) {
    const px = r.side === 'LONG' ? quote.bid : quote.ask;
    const sl = r.stop_loss === null ? null : Number(r.stop_loss);
    const slHit = sl !== null && (r.side === 'LONG' ? px <= sl : px >= sl);
    const source = slHit ? 'STOP_LOSS' : 'TAKE_PROFIT';
    try {
      const out = await closePosition(Number(r.user_id), Number(r.id), { source });
      stats.protectionCloses++;
      emitAccount(r.user_id, 'position_closed', { reason: source, ...out });
    } catch (err) {
      // POSITION_CLOSED / POSITION_CHANGED: someone else got there first.
      if (err.code !== 'POSITION_CLOSED' && err.code !== 'POSITION_CHANGED') logError(`${source} position ${r.id}`, err);
    }
  }
}

async function checkStopOut() {
  const rows = await query(
    `SELECT p.id, p.user_id, p.asset_id, p.side, p.quantity, p.avg_entry_price, p.margin_used, w.balance
       FROM positions p
       JOIN wallets w ON w.user_id = p.user_id AND w.currency = 'USD'
      WHERE p.status = 'OPEN'
        AND p.user_id IN (SELECT DISTINCT p2.user_id FROM positions p2 JOIN assets a ON a.id = p2.asset_id
                           WHERE p2.status = 'OPEN' AND a.max_leverage > 1)`
  );
  const accounts = new Map();
  for (const r of rows) {
    const asset = marketService.getAssetById(r.asset_id);
    const quote = asset && marketService.getQuote(asset.id);
    if (!quote) continue;
    const acc = accounts.get(r.user_id) ?? { balance: Number(r.balance), spotMargin: 0, fxMargin: 0, fxUnrealized: 0, fx: [] };
    accounts.set(r.user_id, acc);
    const p = { side: r.side, quantity: Number(r.quantity), avgEntryPrice: Number(r.avg_entry_price) };
    if (asset.maxLeverage <= 1) {
      acc.spotMargin += Number(r.margin_used);
    } else {
      const upnl = unrealizedPnl(p, markPrice(p, quote), quoteToUsd(asset));
      acc.fxMargin += Number(r.margin_used);
      acc.fxUnrealized += upnl;
      acc.fx.push({ id: Number(r.id), upnl });
    }
  }
  for (const [userId, acc] of accounts) {
    if (!acc.fx.length) continue;
    const level = marginLevel(acc.balance - acc.spotMargin + acc.fxUnrealized, acc.fxMargin);
    if (level >= config.trading.stopOutLevelPct) continue;
    const worst = acc.fx.reduce((a, b) => (b.upnl < a.upnl ? b : a));
    try {
      const out = await closePosition(Number(userId), worst.id, { source: 'SYSTEM' });
      stats.stopOuts++;
      console.warn(`[risk] stop-out: user ${userId} margin level ${level.toFixed(1)}% → closed position ${worst.id}`);
      emitAccount(userId, 'stop_out', { marginLevel: Number(level.toFixed(2)), ...out });
    } catch (err) {
      if (err.code !== 'POSITION_CLOSED' && err.code !== 'POSITION_CHANGED') logError(`stop-out position ${worst.id}`, err);
    }
  }
}

export async function runRiskPass() {
  if (running) return; // never overlap passes
  running = true;
  try {
    for (const asset of marketService.getAssets()) {
      const quote = marketService.getQuote(asset.id);
      if (!quote || Date.now() - Date.parse(quote.ts) > config.trading.maxQuoteAgeMs) continue;
      await matchLimitOrders(asset, quote);
      await checkProtection(asset, quote);
    }
    await checkStopOut();
    stats.passes++;
  } catch (err) {
    logError('risk pass', err);
  } finally {
    running = false;
  }
}

export function startRiskEngine() {
  if (timer) return;
  timer = setInterval(runRiskPass, RISK_INTERVAL_MS);
  timer.unref?.();
}

export function stopRiskEngine() {
  clearInterval(timer);
  timer = null;
}

export const riskEngineStats = () => ({ running: Boolean(timer), intervalMs: RISK_INTERVAL_MS, ...stats });
