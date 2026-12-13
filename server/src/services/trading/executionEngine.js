/**
 * Order execution engine (paper trading).
 *
 * Every state change runs in ONE database transaction that first locks the
 * user's USD wallet row (SELECT … FOR UPDATE). That lock serialises all
 * trading activity of a user, so two concurrent orders can never spend the
 * same cash. Lock order is always wallet → position → order, which keeps
 * deadlocks rare; withTransaction() retries the ones InnoDB still reports.
 *
 * Wallet model (single USD wallet)
 *   balance   cash: deposits ± realised P&L − fees
 *   reserved  margin held by open positions + cash held by OPEN limit orders
 *   free      min(balance, equity) − reserved      (equity = balance + unrealised P&L)
 * A fill that opens or adds exposure needs free ≥ 0 afterwards.
 * Every change writes a wallet_transactions row (RESERVE, RELEASE,
 * REALIZED_PNL, FEE, ADJUSTMENT) so the ledger replays to the balance.
 *
 * Execution prices: MARKET buys fill at the ask, sells at the bid. A LIMIT
 * order that is marketable on arrival fills immediately at the (better)
 * market price; otherwise GTC rests as OPEN (filled later by riskEngine.js)
 * and IOC expires.
 *
 * Events are emitted only after the transaction commits.
 */
import { withTransaction, query, queryOne } from '../../db/pool.js';
import { config } from '../../config/env.js';
import { marketService } from '../market/marketService.js';
import { unprocessable, notFound, serviceUnavailable, AppError } from '../../utils/errors.js';
import {
  applyFill,
  splitFill,
  sideToDirection,
  unrealizedPnl,
  marginFor,
  feeFor,
  roundMoney,
  protectionError,
} from './positionMath.js';
import { quoteToUsd } from './fx.js';
import { checkOrderRules, checkQuantity } from './validation.js';
import { emitAccount } from './events.js';

const TX = { isolationLevel: 'READ COMMITTED' };
const num = (v) => (v === null || v === undefined ? null : Number(v));
const isSpot = (asset) => asset.maxLeverage <= 1;

// ───────────────────────────── row mappers ─────────────────────────────

export function mapPosition(row) {
  if (!row) return null;
  const asset = marketService.getAssetById(row.asset_id);
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    assetId: Number(row.asset_id),
    symbol: asset?.symbol ?? null,
    side: row.side,
    quantity: Number(row.quantity),
    avgEntryPrice: Number(row.avg_entry_price),
    leverage: Number(row.leverage),
    marginUsed: Number(row.margin_used),
    stopLoss: num(row.stop_loss),
    takeProfit: num(row.take_profit),
    realizedPnl: Number(row.realized_pnl),
    feesPaid: Number(row.fees_paid),
    status: row.status,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    updatedAt: row.updated_at,
  };
}

export function mapOrder(row) {
  if (!row) return null;
  const asset = marketService.getAssetById(row.asset_id);
  return {
    id: Number(row.id),
    clientOrderId: row.client_order_id,
    assetId: Number(row.asset_id),
    symbol: asset?.symbol ?? null,
    side: row.side,
    type: row.order_type,
    timeInForce: row.time_in_force,
    quantity: Number(row.quantity),
    limitPrice: num(row.limit_price),
    stopLoss: num(row.stop_loss),
    takeProfit: num(row.take_profit),
    leverage: Number(row.leverage),
    status: row.status,
    filledQuantity: Number(row.filled_quantity),
    avgFillPrice: num(row.avg_fill_price),
    reservedAmount: Number(row.reserved_amount),
    source: row.source,
    signalId: num(row.signal_id),
    positionId: num(row.position_id),
    rejectReason: row.reject_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    filledAt: row.filled_at,
    cancelledAt: row.cancelled_at,
  };
}

export function mapTrade(row) {
  const asset = marketService.getAssetById(row.asset_id);
  return {
    id: Number(row.id),
    orderId: Number(row.order_id),
    assetId: Number(row.asset_id),
    symbol: asset?.symbol ?? null,
    positionId: num(row.position_id),
    side: row.side,
    quantity: Number(row.quantity),
    price: Number(row.price),
    notional: Number(row.notional),
    fee: Number(row.fee),
    feeCurrency: row.fee_currency,
    realizedPnl: Number(row.realized_pnl),
    executedAt: row.executed_at,
  };
}

/** Internal camelCase position used by positionMath. */
const toCalcPosition = (p) =>
  p && {
    id: p.id,
    side: p.side,
    quantity: p.quantity,
    avgEntryPrice: p.avgEntryPrice,
    marginUsed: p.marginUsed,
    realizedPnl: p.realizedPnl,
    feesPaid: p.feesPaid,
    stopLoss: p.stopLoss,
    takeProfit: p.takeProfit,
  };

// ───────────────────────────── market access ─────────────────────────────

export function requireAsset(symbol) {
  const asset = marketService.getAsset(symbol);
  if (!asset) throw notFound(`Unknown symbol ${symbol}`);
  return asset;
}

/** Latest quote, refusing stale prices (feed down / service not started). */
export function freshQuote(asset) {
  const q = marketService.getQuote(asset.id);
  if (!q) throw serviceUnavailable(`No price for ${asset.symbol} yet – market data is starting`);
  const age = Date.now() - Date.parse(q.ts);
  if (age > config.trading.maxQuoteAgeMs) {
    throw serviceUnavailable(`Price for ${asset.symbol} is stale (${Math.round(age / 1000)}s old)`, { code: 'STALE_PRICE' });
  }
  return q;
}

/** Mark price used for unrealised P&L: what the position would close at. */
export function markPrice(position, quote) {
  return position.side === 'LONG' ? quote.bid : quote.ask;
}

// ───────────────────────────── wallet + ledger ─────────────────────────────

async function lockWallet(conn, userId) {
  const [[w]] = await conn.execute(
    "SELECT id, balance, reserved FROM wallets WHERE user_id = ? AND currency = 'USD' FOR UPDATE",
    [userId]
  );
  if (!w) throw unprocessable('NO_WALLET', 'This account has no USD wallet');
  return { id: Number(w.id), userId, balance: Number(w.balance), reserved: Number(w.reserved) };
}

/** Append a ledger row and apply it to the in-memory wallet. */
async function ledger(conn, w, txType, amount, referenceType, referenceId, note = null) {
  const amt = roundMoney(amount);
  if (amt === 0) return;
  if (txType === 'RESERVE' || txType === 'RELEASE') w.reserved = Math.max(0, roundMoney(w.reserved + amt));
  else w.balance = roundMoney(w.balance + amt);
  await conn.execute(
    `INSERT INTO wallet_transactions
       (wallet_id, user_id, tx_type, amount, balance_after, reserved_after, reference_type, reference_id, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [w.id, w.userId, txType, amt, w.balance, w.reserved, referenceType, referenceId, note]
  );
}

async function saveWallet(conn, w) {
  await conn.execute('UPDATE wallets SET balance = ?, reserved = ? WHERE id = ?', [w.balance, w.reserved, w.id]);
}

/**
 * Unrealised P&L (USD) of the user's open positions at current quotes,
 * optionally excluding one asset. Positions without a quote count as 0.
 */
async function unrealizedTotal(conn, userId, excludeAssetId = null) {
  const [rows] = await conn.execute(
    "SELECT asset_id, side, quantity, avg_entry_price FROM positions WHERE user_id = ? AND status = 'OPEN'",
    [userId]
  );
  let total = 0;
  for (const r of rows) {
    if (Number(r.asset_id) === excludeAssetId) continue;
    const asset = marketService.getAssetById(r.asset_id);
    const q = asset && marketService.getQuote(asset.id);
    if (!q) continue;
    const p = { side: r.side, quantity: Number(r.quantity), avgEntryPrice: Number(r.avg_entry_price) };
    total += unrealizedPnl(p, markPrice(p, q), quoteToUsd(asset));
  }
  return roundMoney(total);
}

async function lockOpenPosition(conn, userId, assetId) {
  const [[row]] = await conn.execute(
    "SELECT * FROM positions WHERE user_id = ? AND asset_id = ? AND status = 'OPEN' FOR UPDATE",
    [userId, assetId]
  );
  return mapPosition(row);
}

/** Quantity already committed by other OPEN sell limit orders (spot assets can't oversell). */
async function openSellQty(conn, userId, assetId, excludeOrderId = 0) {
  const [[r]] = await conn.execute(
    `SELECT COALESCE(SUM(quantity - filled_quantity), 0) AS qty FROM orders
      WHERE user_id = ? AND asset_id = ? AND status = 'OPEN' AND side = 'SELL' AND id <> ?`,
    [userId, assetId, excludeOrderId]
  );
  return Number(r.qty);
}

// ───────────────────────────── core fill ─────────────────────────────

/**
 * Execute one fill inside an open transaction (wallet already locked).
 * Writes positions, trades and ledger rows; updates the in-memory wallet.
 *
 * @param ctx {
 *   conn, w, asset, position (current open position | null),
 *   order: { id, side, stopLoss, takeProfit, leverage },
 *   qty, price, requireFunds, releaseReserved (cash held by a limit order)
 * }
 * @returns { trades: [ids], position (open after fill | null), closedPositionId, realizedPnl, fee }
 */
async function executeFill(ctx) {
  const { conn, w, asset, position, order, qty, price, requireFunds, releaseReserved = 0 } = ctx;
  const q2u = quoteToUsd(asset);
  const res = applyFill(toCalcPosition(position), {
    side: order.side,
    qty,
    price,
    leverage: order.leverage,
    quoteToUsd: q2u,
    feeBps: config.trading.feeBps,
    qtyDp: asset.qtyPrecision,
  });

  if (isSpot(asset) && res.position?.side === 'SHORT') {
    throw unprocessable('INSUFFICIENT_POSITION', `${asset.symbol} is traded spot: you can only sell what you hold`);
  }

  // Free margin check for fills that add exposure.
  if (requireFunds && res.marginLocked > 0) {
    const otherUnrealized = await unrealizedTotal(conn, w.userId, asset.id);
    const quote = marketService.getQuote(asset.id);
    const newUnrealized =
      res.position && quote ? unrealizedPnl(res.position, markPrice(res.position, quote), q2u) : 0;
    const balanceAfter = w.balance + res.realizedPnl - res.fee;
    const reservedAfter = w.reserved - releaseReserved - res.marginReleased + res.marginLocked;
    const equityAfter = balanceAfter + otherUnrealized + newUnrealized;
    const freeAfter = Math.min(balanceAfter, equityAfter) - reservedAfter;
    if (freeAfter < -1e-8) {
      const freeNow = Math.min(w.balance, w.balance + otherUnrealized) - w.reserved + releaseReserved;
      throw unprocessable('INSUFFICIENT_FUNDS', 'Not enough free margin for this order', {
        required: roundMoney(res.marginLocked + res.fee),
        available: roundMoney(Math.max(0, freeNow)),
      });
    }
  }

  const leverageOf = (p) => p?.leverage ?? 1;
  let closedPositionId = null;
  let openPositionId = position?.id ?? null;
  let finalPosition = res.position;

  // 1. Close (or keep reducing) the existing position.
  if (res.closedPosition) {
    closedPositionId = position.id;
    await conn.execute(
      `UPDATE positions SET status = 'CLOSED', closed_at = UTC_TIMESTAMP(), margin_used = 0,
              realized_pnl = ?, fees_paid = ?
        WHERE id = ?`,
      [res.closedPosition.realizedPnl, res.closedPosition.feesPaid, position.id]
    );
    openPositionId = null;
  }

  // 2. Protection levels for the resulting position.
  const hasNewLevels = order.stopLoss !== undefined || order.takeProfit !== undefined;
  if (finalPosition) {
    const prevSl = finalPosition.isNew ? null : position.stopLoss;
    const prevTp = finalPosition.isNew ? null : position.takeProfit;
    finalPosition.stopLoss = hasNewLevels && order.stopLoss !== undefined ? order.stopLoss : prevSl;
    finalPosition.takeProfit = hasNewLevels && order.takeProfit !== undefined ? order.takeProfit : prevTp;
  }

  // 3. Write the open position (new, flipped, or updated in place).
  if (finalPosition?.isNew) {
    const [ins] = await conn.execute(
      `INSERT INTO positions
         (user_id, asset_id, side, quantity, avg_entry_price, leverage, margin_used, stop_loss, take_profit,
          realized_pnl, fees_paid, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'OPEN')`,
      [
        w.userId,
        asset.id,
        finalPosition.side,
        finalPosition.quantity,
        finalPosition.avgEntryPrice,
        leverageOf(finalPosition),
        finalPosition.marginUsed,
        finalPosition.stopLoss ?? null,
        finalPosition.takeProfit ?? null,
        finalPosition.feesPaid,
      ]
    );
    openPositionId = ins.insertId;
  } else if (finalPosition) {
    await conn.execute(
      `UPDATE positions SET quantity = ?, avg_entry_price = ?, leverage = ?, margin_used = ?,
              stop_loss = ?, take_profit = ?, realized_pnl = ?, fees_paid = ?
        WHERE id = ?`,
      [
        finalPosition.quantity,
        finalPosition.avgEntryPrice,
        leverageOf(finalPosition),
        finalPosition.marginUsed,
        finalPosition.stopLoss ?? null,
        finalPosition.takeProfit ?? null,
        finalPosition.realizedPnl,
        finalPosition.feesPaid,
        position.id,
      ]
    );
  }

  // 4. Trades: a flip is recorded as a closing fill and an opening fill.
  const { reduceQty, openQty } = splitFill(toCalcPosition(position), order.side, qty);
  const legs = [];
  if (reduceQty > 0 && openQty > 0) {
    const reduceFee = roundMoney(res.fee * (reduceQty / qty));
    legs.push({ qty: reduceQty, positionId: closedPositionId ?? position.id, fee: reduceFee, pnl: res.realizedPnl });
    legs.push({ qty: openQty, positionId: openPositionId, fee: roundMoney(res.fee - reduceFee), pnl: 0 });
  } else {
    legs.push({ qty, positionId: closedPositionId ?? openPositionId, fee: res.fee, pnl: res.realizedPnl });
  }
  const tradeIds = [];
  for (const leg of legs) {
    const [t] = await conn.execute(
      `INSERT INTO trades (order_id, user_id, asset_id, position_id, side, quantity, price, notional, fee, fee_currency, realized_pnl)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'USD', ?)`,
      [order.id, w.userId, asset.id, leg.positionId, order.side, leg.qty, price, roundMoney(leg.qty * price), leg.fee, leg.pnl]
    );
    tradeIds.push(t.insertId);
  }

  // 5. Ledger.
  const ref = tradeIds[0];
  await ledger(conn, w, 'RELEASE', -res.marginReleased, 'TRADE', ref, 'Margin released');
  await ledger(conn, w, 'REALIZED_PNL', res.realizedPnl, 'TRADE', ref, `Realised P&L ${asset.symbol}`);
  await ledger(conn, w, 'FEE', -res.fee, 'TRADE', ref, `Trading fee ${config.trading.feeBps} bps`);
  if (w.balance < 0) {
    // Negative balance protection: losses beyond the account's cash are written off.
    await ledger(conn, w, 'ADJUSTMENT', -w.balance, 'TRADE', ref, 'Negative balance protection');
  }
  await ledger(conn, w, 'RESERVE', res.marginLocked, 'TRADE', ref, 'Margin locked');

  return {
    tradeIds,
    positionId: openPositionId ?? closedPositionId,
    openPositionId,
    closedPositionId,
    realizedPnl: res.realizedPnl,
    fee: res.fee,
  };
}

// ───────────────────────────── helpers ─────────────────────────────

function executionPrice(side, quote) {
  return side === 'BUY' ? quote.ask : quote.bid;
}

function isMarketable(side, limitPrice, quote) {
  return side === 'BUY' ? limitPrice >= quote.ask : limitPrice <= quote.bid;
}

/** Cash held while a GTC limit order rests: margin for the part that adds exposure + fee. */
function limitReservation(asset, position, side, qty, limitPrice, leverage) {
  const { openQty } = splitFill(toCalcPosition(position), side, qty);
  const q2u = quoteToUsd(asset);
  const margin = openQty > 0 ? marginFor(openQty, limitPrice, q2u, leverage) : 0;
  const fee = feeFor(qty * limitPrice * q2u, config.trading.feeBps);
  return roundMoney(margin + fee);
}

async function loadSignal(signalId, asset, side) {
  const s = await queryOne('SELECT id, asset_id, direction, status FROM ai_signals WHERE id = ?', [signalId]);
  if (!s) throw notFound(`Signal ${signalId} not found`);
  if (Number(s.asset_id) !== asset.id) throw unprocessable('SIGNAL_MISMATCH', 'The signal is for a different asset');
  if (s.direction === 'HOLD') throw unprocessable('SIGNAL_MISMATCH', 'A HOLD signal cannot be traded');
  if (s.direction !== side) throw unprocessable('SIGNAL_MISMATCH', `The signal recommends ${s.direction}, not ${side}`);
  return s;
}

async function findByClientId(userId, clientOrderId) {
  const row = await queryOne('SELECT * FROM orders WHERE user_id = ? AND client_order_id = ?', [userId, clientOrderId]);
  return row ? getOrder(userId, row.id) : null;
}

// ───────────────────────────── public API ─────────────────────────────

/**
 * Place an order.
 * @returns { order, trades, position, idempotent }
 */
export async function placeOrder(userId, input, { source = 'USER', reduceOnlyPositionId = null } = {}) {
  const asset = requireAsset(input.symbol);

  if (input.clientOrderId) {
    const existing = await findByClientId(userId, input.clientOrderId);
    if (existing) return { ...existing, idempotent: true };
  }

  const reduceOnly = reduceOnlyPositionId !== null;
  const rules = checkOrderRules(asset, input, { reduceOnly });
  if (input.signalId) {
    if (input.confirmed !== true) {
      throw unprocessable('CONFIRMATION_REQUIRED', 'Orders created from an AI signal must be confirmed by the user (confirmed: true)');
    }
    await loadSignal(input.signalId, asset, input.side);
  }
  const quote = freshQuote(asset);

  // SL/TP must be on the right side of the expected entry.
  const refPrice = input.type === 'LIMIT' ? rules.limitPrice : executionPrice(input.side, quote);
  const pErr = protectionError(input.side, refPrice, rules.stopLoss, rules.takeProfit);
  if (pErr) throw unprocessable('INVALID_PROTECTION', pErr, [{ path: 'body', message: pErr }]);

  let result;
  try {
    result = await withTransaction(async (conn) => {
      const w = await lockWallet(conn, userId);
      const position = await lockOpenPosition(conn, userId, asset.id);
      const { reduceQty, openQty } = splitFill(toCalcPosition(position), input.side, input.quantity);

      if (reduceOnly) {
        if (!position || position.id !== reduceOnlyPositionId || openQty > 0) {
          throw unprocessable('POSITION_CHANGED', 'The position changed; refresh and try again');
        }
        const remainder = position.quantity - reduceQty;
        if (remainder > 1e-12 && remainder < asset.minQty) {
          throw unprocessable('INVALID_QUANTITY', `That would leave ${remainder} open, below the minimum of ${asset.minQty}; close it all instead`);
        }
      }
      if ((rules.stopLoss != null || rules.takeProfit != null) && openQty === 0) {
        throw unprocessable('INVALID_PROTECTION', 'Stop-loss / take-profit only apply to orders that open or add to a position');
      }
      if (isSpot(asset) && input.side === 'SELL' && !reduceOnly) {
        // (Closing a position is always allowed; resting sells that no longer
        // fit are rejected when they trigger.)
        const held = position?.side === 'LONG' ? position.quantity : 0;
        const committed = await openSellQty(conn, userId, asset.id);
        if (input.quantity > held - committed + 1e-12) {
          throw unprocessable(
            'INSUFFICIENT_POSITION',
            `${asset.symbol} is traded spot: you hold ${held}` + (committed ? ` (${committed} already in open sell orders)` : ''),
            { held, committed }
          );
        }
      }

      const [ins] = await conn.execute(
        `INSERT INTO orders
           (user_id, asset_id, client_order_id, side, order_type, time_in_force, quantity, limit_price,
            stop_loss, take_profit, leverage, status, source, signal_id, position_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`,
        [
          userId,
          asset.id,
          input.clientOrderId ?? null,
          input.side,
          input.type,
          input.type === 'MARKET' ? 'IOC' : input.timeInForce,
          input.quantity,
          rules.limitPrice,
          rules.stopLoss ?? null,
          rules.takeProfit ?? null,
          rules.leverage,
          source,
          input.signalId ?? null,
          position?.id ?? null,
        ]
      );
      const orderId = ins.insertId;
      const order = {
        id: orderId,
        side: input.side,
        leverage: rules.leverage,
        stopLoss: rules.stopLoss,
        takeProfit: rules.takeProfit,
      };

      const fillNow = input.type === 'MARKET' || isMarketable(input.side, rules.limitPrice, quote);
      if (fillNow) {
        const price = executionPrice(input.side, quote);
        const fill = await executeFill({
          conn,
          w,
          asset,
          position,
          order,
          qty: input.quantity,
          price,
          requireFunds: source === 'USER',
        });
        await saveWallet(conn, w);
        await conn.execute(
          `UPDATE orders SET status = 'FILLED', filled_quantity = quantity, avg_fill_price = ?, position_id = ?,
                  filled_at = UTC_TIMESTAMP(3)
            WHERE id = ?`,
          [price, fill.positionId, orderId]
        );
        return { orderId, event: 'order_filled', reduceQty };
      }

      if (input.timeInForce === 'IOC') {
        await conn.execute(
          "UPDATE orders SET status = 'EXPIRED', cancelled_at = UTC_TIMESTAMP(3), reject_reason = ? WHERE id = ?",
          ['IOC limit order was not immediately marketable', orderId]
        );
        return { orderId, event: 'order_expired' };
      }

      // Resting GTC limit order: hold its cash now so it can't be spent twice.
      const reserve = limitReservation(asset, position, input.side, input.quantity, rules.limitPrice, rules.leverage);
      const otherUnrealized = await unrealizedTotal(conn, userId);
      const free = Math.min(w.balance, w.balance + otherUnrealized) - w.reserved;
      if (reserve > free + 1e-8) {
        throw unprocessable('INSUFFICIENT_FUNDS', 'Not enough free margin to place this limit order', {
          required: reserve,
          available: roundMoney(Math.max(0, free)),
        });
      }
      await ledger(conn, w, 'RESERVE', reserve, 'ORDER', orderId, 'Limit order reserve');
      await saveWallet(conn, w);
      await conn.execute("UPDATE orders SET status = 'OPEN', reserved_amount = ? WHERE id = ?", [reserve, orderId]);
      return { orderId, event: 'order_open' };
    }, TX);
  } catch (err) {
    // Two requests with the same clientOrderId raced: return the winner.
    if (err.code === 'ER_DUP_ENTRY' && input.clientOrderId) {
      const existing = await findByClientId(userId, input.clientOrderId);
      if (existing) return { ...existing, idempotent: true };
    }
    throw err;
  }

  const out = await getOrder(userId, result.orderId);
  emitAccount(userId, result.event, out);
  return { ...out, idempotent: false };
}

/**
 * Estimate an order without placing it: execution price, notional, margin,
 * fee, free margin before/after, and the reasons it would be rejected.
 */
export async function previewOrder(userId, input) {
  const asset = requireAsset(input.symbol);
  const reasons = [];
  let rules;
  try {
    rules = checkOrderRules(asset, input);
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    reasons.push({ code: err.code, message: err.message });
    rules = { leverage: Math.min(input.leverage ?? 1, asset.maxLeverage), limitPrice: input.limitPrice ?? null, stopLoss: input.stopLoss, takeProfit: input.takeProfit };
  }
  const quote = freshQuote(asset);
  const marketPrice = executionPrice(input.side, quote);
  const fillsNow = input.type === 'MARKET' || isMarketable(input.side, rules.limitPrice, quote);
  const price = fillsNow ? marketPrice : rules.limitPrice;
  const q2u = quoteToUsd(asset);

  const wallet = await queryOne("SELECT balance, reserved FROM wallets WHERE user_id = ? AND currency = 'USD'", [userId]);
  const posRow = await queryOne("SELECT * FROM positions WHERE user_id = ? AND asset_id = ? AND status = 'OPEN'", [userId, asset.id]);
  const position = mapPosition(posRow);
  const balance = Number(wallet?.balance ?? 0);
  const reserved = Number(wallet?.reserved ?? 0);
  const unrealized = await unrealizedTotal({ execute: (s, p) => query(s, p).then((r) => [r]) }, userId);
  const freeBefore = roundMoney(Math.min(balance, balance + unrealized) - reserved);

  const res = applyFill(toCalcPosition(position), {
    side: input.side,
    qty: input.quantity,
    price,
    leverage: rules.leverage,
    quoteToUsd: q2u,
    feeBps: config.trading.feeBps,
    qtyDp: asset.qtyPrecision,
  });
  const required = roundMoney(fillsNow ? res.marginLocked + res.fee : limitReservation(asset, position, input.side, input.quantity, price, rules.leverage));
  const freeAfter = fillsNow
    ? roundMoney(freeBefore + res.marginReleased + res.realizedPnl - res.fee - res.marginLocked)
    : roundMoney(freeBefore - required);

  if (isSpot(asset) && res.position?.side === 'SHORT') {
    reasons.push({ code: 'INSUFFICIENT_POSITION', message: `${asset.symbol} is traded spot: you can only sell what you hold` });
  }
  if ((res.marginLocked > 0 || !fillsNow) && freeAfter < 0) {
    reasons.push({ code: 'INSUFFICIENT_FUNDS', message: 'Not enough free margin for this order' });
  }
  const pErr = protectionError(input.side, price, rules.stopLoss, rules.takeProfit);
  if (pErr) reasons.push({ code: 'INVALID_PROTECTION', message: pErr });
  if (input.signalId && input.confirmed !== true) {
    reasons.push({ code: 'CONFIRMATION_REQUIRED', message: 'Confirm the AI signal before placing the order' });
  }

  return {
    symbol: asset.symbol,
    side: input.side,
    type: input.type,
    quantity: input.quantity,
    leverage: rules.leverage,
    fillsImmediately: fillsNow,
    estimatedPrice: price,
    bid: quote.bid,
    ask: quote.ask,
    notional: roundMoney(input.quantity * price),
    notionalUsd: res.notionalUsd,
    quoteCurrency: asset.quoteCurrency,
    quoteToUsd: q2u,
    marginRequired: res.marginLocked,
    fee: res.fee,
    totalRequired: required,
    estimatedRealizedPnl: res.realizedPnl,
    effect: (() => {
      const { reduceQty, openQty } = splitFill(toCalcPosition(position), input.side, input.quantity);
      return { reduces: reduceQty, opens: openQty, flips: res.flipped, resultingSide: res.position?.side ?? null, resultingQuantity: res.position?.quantity ?? 0 };
    })(),
    freeMarginBefore: freeBefore,
    freeMarginAfter: freeAfter,
    ok: reasons.length === 0,
    reasons,
  };
}

/** Cancel a resting limit order and release its reserve. */
export async function cancelOrder(userId, orderId) {
  await withTransaction(async (conn) => {
    const w = await lockWallet(conn, userId);
    const [[row]] = await conn.execute('SELECT * FROM orders WHERE id = ? AND user_id = ? FOR UPDATE', [orderId, userId]);
    if (!row) throw notFound('Order not found');
    if (row.status !== 'OPEN') {
      throw unprocessable('ORDER_NOT_CANCELLABLE', `Order is ${row.status}; only OPEN orders can be cancelled`);
    }
    await ledger(conn, w, 'RELEASE', -Number(row.reserved_amount), 'ORDER', row.id, 'Limit order cancelled');
    await saveWallet(conn, w);
    await conn.execute(
      "UPDATE orders SET status = 'CANCELLED', reserved_amount = 0, cancelled_at = UTC_TIMESTAMP(3) WHERE id = ?",
      [row.id]
    );
  }, TX);
  const out = await getOrder(userId, orderId);
  emitAccount(userId, 'order_cancelled', out);
  return out;
}

/**
 * Fill a resting limit order (called by the risk engine when the market
 * crosses its price). Re-checks everything under lock; if the account can no
 * longer afford it, the order is REJECTED and its reserve released.
 * @returns 'FILLED' | 'REJECTED' | 'SKIPPED'
 */
export async function fillOpenLimitOrder(orderId) {
  let outcome = 'SKIPPED';
  let userId = null;
  const head = await queryOne("SELECT user_id FROM orders WHERE id = ? AND status = 'OPEN'", [orderId]);
  if (!head) return outcome;
  userId = Number(head.user_id);

  await withTransaction(async (conn) => {
    outcome = 'SKIPPED';
    const w = await lockWallet(conn, userId);
    const [[row]] = await conn.execute("SELECT * FROM orders WHERE id = ? AND status = 'OPEN' FOR UPDATE", [orderId]);
    if (!row) return;
    const asset = marketService.getAssetById(row.asset_id);
    const quote = asset && marketService.getQuote(asset.id);
    const limitPrice = Number(row.limit_price);
    if (!quote || !isMarketable(row.side, limitPrice, quote)) return;

    const position = await lockOpenPosition(conn, userId, asset.id);
    const order = {
      id: Number(row.id),
      side: row.side,
      leverage: Number(row.leverage),
      stopLoss: row.stop_loss === null ? undefined : Number(row.stop_loss),
      takeProfit: row.take_profit === null ? undefined : Number(row.take_profit),
    };
    const reserved = Number(row.reserved_amount);
    // Fill at the limit price or better.
    const price = row.side === 'BUY' ? Math.min(limitPrice, quote.ask) : Math.max(limitPrice, quote.bid);
    const qty = Number(row.quantity) - Number(row.filled_quantity);

    try {
      await ledger(conn, w, 'RELEASE', -reserved, 'ORDER', order.id, 'Limit order reserve released');
      // SL/TP on a resting order that no longer opens exposure are dropped.
      const { openQty } = splitFill(toCalcPosition(position), row.side, qty);
      if (openQty === 0) {
        order.stopLoss = undefined;
        order.takeProfit = undefined;
      }
      const fill = await executeFill({ conn, w, asset, position, order, qty, price, requireFunds: true });
      await saveWallet(conn, w);
      await conn.execute(
        `UPDATE orders SET status = 'FILLED', filled_quantity = quantity, avg_fill_price = ?, position_id = ?,
                reserved_amount = 0, filled_at = UTC_TIMESTAMP(3)
          WHERE id = ?`,
        [price, fill.positionId, order.id]
      );
      outcome = 'FILLED';
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      // Business rejection (funds, spot oversell): the fill's writes must not
      // survive, so throw a marker and record the rejection in a fresh transaction.
      throw Object.assign(new Error('reject'), { rejectWith: err });
    }
  }, TX).catch(async (err) => {
    if (!err.rejectWith) throw err;
    await withTransaction(async (conn) => {
      const w = await lockWallet(conn, userId);
      const [[row]] = await conn.execute("SELECT * FROM orders WHERE id = ? AND status = 'OPEN' FOR UPDATE", [orderId]);
      if (!row) return;
      await ledger(conn, w, 'RELEASE', -Number(row.reserved_amount), 'ORDER', row.id, 'Limit order rejected');
      await saveWallet(conn, w);
      await conn.execute(
        "UPDATE orders SET status = 'REJECTED', reserved_amount = 0, reject_reason = ?, cancelled_at = UTC_TIMESTAMP(3) WHERE id = ?",
        [err.rejectWith.message.slice(0, 255), row.id]
      );
      outcome = 'REJECTED';
    }, TX);
  });

  if (outcome !== 'SKIPPED') {
    const out = await getOrder(userId, orderId);
    emitAccount(userId, outcome === 'FILLED' ? 'order_filled' : 'order_rejected', out);
  }
  return outcome;
}

/**
 * Close all or part of an open position at market.
 * `source` is USER for manual closes, STOP_LOSS / TAKE_PROFIT / SYSTEM for automatic ones.
 */
export async function closePosition(userId, positionId, { quantity, source = 'USER' } = {}) {
  const row = await queryOne('SELECT * FROM positions WHERE id = ? AND user_id = ?', [positionId, userId]);
  if (!row) throw notFound('Position not found');
  if (row.status !== 'OPEN') throw unprocessable('POSITION_CLOSED', 'Position is already closed');
  const position = mapPosition(row);
  const asset = marketService.getAssetById(position.assetId);
  const qty = quantity ?? position.quantity;
  if (qty > position.quantity + 1e-12) {
    throw unprocessable('INVALID_QUANTITY', `Position size is ${position.quantity}`, [{ path: 'body.quantity', message: `Max ${position.quantity}` }]);
  }
  if (qty !== position.quantity) checkQuantity(asset, qty);

  return placeOrder(
    userId,
    {
      symbol: asset.symbol,
      side: position.side === 'LONG' ? 'SELL' : 'BUY',
      type: 'MARKET',
      quantity: qty,
      // Informational only: a closing order locks no margin.
      leverage: Math.min(asset.maxLeverage, Math.max(1, Math.round(position.leverage))),
    },
    { source, reduceOnlyPositionId: position.id }
  );
}

/** Set / clear SL and TP on an open position (undefined keeps, null clears). */
export async function updatePositionProtection(userId, positionId, { stopLoss, takeProfit }) {
  await withTransaction(async (conn) => {
    const [[row]] = await conn.execute('SELECT * FROM positions WHERE id = ? AND user_id = ? FOR UPDATE', [positionId, userId]);
    if (!row) throw notFound('Position not found');
    if (row.status !== 'OPEN') throw unprocessable('POSITION_CLOSED', 'Position is closed');
    const position = mapPosition(row);
    const asset = marketService.getAssetById(position.assetId);
    const quote = freshQuote(asset);
    const round = (v) => (v === null || v === undefined ? v : Number(v.toFixed(asset.pricePrecision)));
    const sl = stopLoss === undefined ? position.stopLoss : round(stopLoss);
    const tp = takeProfit === undefined ? position.takeProfit : round(takeProfit);
    // Must not trigger immediately: compare with the price the position would close at.
    const err = protectionError(position.side, markPrice(position, quote), sl, tp);
    if (err) throw unprocessable('INVALID_PROTECTION', err.replace('entry price', 'current price'));
    await conn.execute('UPDATE positions SET stop_loss = ?, take_profit = ? WHERE id = ?', [sl ?? null, tp ?? null, position.id]);
  }, TX);
  const updated = mapPosition(await queryOne('SELECT * FROM positions WHERE id = ?', [positionId]));
  emitAccount(userId, 'position_updated', updated);
  return updated;
}

/** One order with its fills and the position it touched. */
export async function getOrder(userId, orderId) {
  const row = await queryOne('SELECT * FROM orders WHERE id = ? AND user_id = ?', [orderId, userId]);
  if (!row) throw notFound('Order not found');
  const trades = await query('SELECT * FROM trades WHERE order_id = ? ORDER BY id', [orderId]);
  const position = row.position_id
    ? mapPosition(await queryOne('SELECT * FROM positions WHERE id = ?', [row.position_id]))
    : null;
  return { order: mapOrder(row), trades: trades.map(mapTrade), position };
}

export { sideToDirection };
