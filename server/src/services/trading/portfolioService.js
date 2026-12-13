/**
 * Read side of the trading engine: account summary, positions (marked to
 * market), orders, trades and the wallet ledger. Lists use keyset
 * pagination: pass the returned `nextCursor` as `cursor`.
 */
import { query, queryOne } from '../../db/pool.js';
import { config } from '../../config/env.js';
import { marketService } from '../market/marketService.js';
import { mapOrder, mapPosition, mapTrade, markPrice } from './executionEngine.js';
import { unrealizedPnl, marginLevel, roundMoney } from './positionMath.js';
import { quoteToUsd } from './fx.js';

const page = (rows, limit, mapper) => {
  const items = rows.slice(0, limit).map(mapper);
  return { items, nextCursor: rows.length > limit ? items[items.length - 1].id : null };
};

/** Add live mark price, unrealised P&L and value to an open position. */
export function enrichPosition(p) {
  if (!p || p.status !== 'OPEN') return p;
  const asset = marketService.getAssetById(p.assetId);
  const quote = asset && marketService.getQuote(asset.id);
  if (!quote) return { ...p, markPrice: null, unrealizedPnl: null, unrealizedPnlPct: null, valueUsd: null };
  let q2u = 1;
  try {
    q2u = quoteToUsd(asset);
  } catch {
    /* no FX rate yet – values in quote currency */
  }
  const mark = markPrice(p, quote);
  const upnl = unrealizedPnl(p, mark, q2u);
  return {
    ...p,
    markPrice: mark,
    unrealizedPnl: upnl,
    unrealizedPnlPct: p.marginUsed > 0 ? Number(((upnl / p.marginUsed) * 100).toFixed(2)) : null,
    valueUsd: roundMoney(p.quantity * mark * q2u),
    quoteCurrency: asset.quoteCurrency,
  };
}

export async function getSummary(userId) {
  const wallet = await queryOne("SELECT id, balance, reserved FROM wallets WHERE user_id = ? AND currency = 'USD'", [userId]);
  const balance = Number(wallet?.balance ?? 0);
  const reserved = Number(wallet?.reserved ?? 0);

  const positions = (await query("SELECT * FROM positions WHERE user_id = ? AND status = 'OPEN'", [userId]))
    .map(mapPosition)
    .map(enrichPosition);
  const unrealized = roundMoney(positions.reduce((s, p) => s + (p.unrealizedPnl ?? 0), 0));
  const positionsMargin = roundMoney(positions.reduce((s, p) => s + p.marginUsed, 0));

  const [agg] = await query(
    `SELECT
       (SELECT COALESCE(SUM(realized_pnl), 0) FROM trades WHERE user_id = ?)                          AS realized,
       (SELECT COALESCE(SUM(fee), 0)          FROM trades WHERE user_id = ?)                          AS fees,
       (SELECT COUNT(*)                       FROM trades WHERE user_id = ?)                          AS tradeCount,
       (SELECT COALESCE(SUM(reserved_amount), 0) FROM orders WHERE user_id = ? AND status = 'OPEN')   AS ordersReserved,
       (SELECT COUNT(*)                       FROM orders WHERE user_id = ? AND status = 'OPEN')      AS openOrders,
       (SELECT COALESCE(SUM(CASE WHEN tx_type = 'DEPOSIT' THEN amount
                                 WHEN tx_type = 'WITHDRAWAL' THEN amount ELSE 0 END), 0)
          FROM wallet_transactions WHERE user_id = ?)                                                 AS netDeposits`,
    [userId, userId, userId, userId, userId, userId]
  );
  const equity = roundMoney(balance + unrealized);
  const netDeposits = Number(agg.netDeposits);
  const level = marginLevel(equity, positionsMargin);

  return {
    currency: 'USD',
    balance,
    equity,
    unrealizedPnl: unrealized,
    reserved,
    positionsMargin,
    ordersReserved: Number(agg.ordersReserved),
    freeMargin: roundMoney(Math.min(balance, equity) - reserved),
    marginLevelPct: Number.isFinite(level) ? Number(level.toFixed(2)) : null,
    stopOutLevelPct: config.trading.stopOutLevelPct,
    realizedPnl: roundMoney(Number(agg.realized)),
    feesPaid: roundMoney(Number(agg.fees)),
    netDeposits,
    totalReturn: roundMoney(equity - netDeposits),
    totalReturnPct: netDeposits > 0 ? Number((((equity - netDeposits) / netDeposits) * 100).toFixed(2)) : null,
    openPositions: positions.length,
    openOrders: Number(agg.openOrders),
    tradeCount: Number(agg.tradeCount),
    feeBps: config.trading.feeBps,
    asOf: new Date().toISOString(),
  };
}

export async function listPositions(userId, { status = 'OPEN', symbol, limit = 50, cursor } = {}) {
  const asset = symbol ? marketService.getAsset(symbol) : null;
  if (symbol && !asset) return { items: [], nextCursor: null };
  const rows = await query(
    `SELECT * FROM positions
      WHERE user_id = ? AND status = ? AND (? IS NULL OR asset_id = ?) AND (? IS NULL OR id < ?)
      ORDER BY id DESC LIMIT ${Number(limit) + 1}`,
    [userId, status, asset?.id ?? null, asset?.id ?? null, cursor ?? null, cursor ?? null]
  );
  return page(rows, limit, (r) => enrichPosition(mapPosition(r)));
}

export async function getPosition(userId, positionId) {
  const row = await queryOne('SELECT * FROM positions WHERE id = ? AND user_id = ?', [positionId, userId]);
  if (!row) return null;
  const trades = await query('SELECT * FROM trades WHERE position_id = ? ORDER BY id', [positionId]);
  return { position: enrichPosition(mapPosition(row)), trades: trades.map(mapTrade) };
}

export async function listOrders(userId, { status, symbol, limit = 50, cursor } = {}) {
  const asset = symbol ? marketService.getAsset(symbol) : null;
  if (symbol && !asset) return { items: [], nextCursor: null };
  const rows = await query(
    `SELECT * FROM orders
      WHERE user_id = ? AND (? IS NULL OR status = ?) AND (? IS NULL OR asset_id = ?) AND (? IS NULL OR id < ?)
      ORDER BY id DESC LIMIT ${Number(limit) + 1}`,
    [userId, status ?? null, status ?? null, asset?.id ?? null, asset?.id ?? null, cursor ?? null, cursor ?? null]
  );
  return page(rows, limit, mapOrder);
}

export async function listTrades(userId, { symbol, limit = 50, cursor } = {}) {
  const asset = symbol ? marketService.getAsset(symbol) : null;
  if (symbol && !asset) return { items: [], nextCursor: null };
  const rows = await query(
    `SELECT * FROM trades
      WHERE user_id = ? AND (? IS NULL OR asset_id = ?) AND (? IS NULL OR id < ?)
      ORDER BY id DESC LIMIT ${Number(limit) + 1}`,
    [userId, asset?.id ?? null, asset?.id ?? null, cursor ?? null, cursor ?? null]
  );
  return page(rows, limit, mapTrade);
}

export async function listTransactions(userId, { type, limit = 50, cursor } = {}) {
  const rows = await query(
    `SELECT id, tx_type, amount, balance_after, reserved_after, reference_type, reference_id, note, created_at
       FROM wallet_transactions
      WHERE user_id = ? AND (? IS NULL OR tx_type = ?) AND (? IS NULL OR id < ?)
      ORDER BY id DESC LIMIT ${Number(limit) + 1}`,
    [userId, type ?? null, type ?? null, cursor ?? null, cursor ?? null]
  );
  return page(rows, limit, (r) => ({
    id: Number(r.id),
    type: r.tx_type,
    amount: Number(r.amount),
    balanceAfter: Number(r.balance_after),
    reservedAfter: Number(r.reserved_after),
    referenceType: r.reference_type,
    referenceId: r.reference_id === null ? null : Number(r.reference_id),
    note: r.note,
    createdAt: r.created_at,
  }));
}
