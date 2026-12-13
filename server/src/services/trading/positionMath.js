/**
 * Pure position / P&L / margin maths for the paper-trading engine.
 * No database, no market access – everything needed is passed in, which
 * makes these functions straightforward to unit test.
 *
 * Model
 *  - One net position per user per asset: LONG or SHORT, with a quantity and
 *    a volume-weighted average entry price.
 *  - Margin: every position locks `notionalUsd / leverage` of the wallet
 *    (wallets.reserved). Crypto is spot (leverage 1, so the full cost is
 *    locked and shorting is not allowed); forex allows up to the asset's
 *    max_leverage and both directions.
 *  - P&L is computed in the quote currency and converted to USD with
 *    `quoteToUsd` (1 for xxx/USD pairs, 1/price for USD/JPY).
 *  - A fill on the opposite side first reduces the position (realising P&L
 *    and releasing margin pro rata); any remainder opens the other way.
 */

export const MONEY_DP = 8;
export const PRICE_DP = 10;

export const roundMoney = (x) => Number(Number(x).toFixed(MONEY_DP));
export const roundPrice = (x) => Number(Number(x).toFixed(PRICE_DP));
export const roundQty = (x, dp) => Number(Number(x).toFixed(dp));

/** True when `value` is a whole multiple of `step` (tolerant to float noise). */
export function isMultipleOf(value, step) {
  const ratio = value / step;
  return Math.abs(ratio - Math.round(ratio)) < 1e-7;
}

export const sideToDirection = (side) => (side === 'BUY' ? 'LONG' : 'SHORT');
export const dirSign = (direction) => (direction === 'LONG' ? 1 : -1);

/** Fee in USD for a fill. */
export const feeFor = (notionalUsd, feeBps) => roundMoney((notionalUsd * feeBps) / 10_000);

/** Margin in USD to hold `qty` at `price`. */
export const marginFor = (qty, price, quoteToUsd, leverage) => roundMoney((qty * price * quoteToUsd) / leverage);

/** Unrealised P&L in USD of a position marked at `markPrice`. */
export function unrealizedPnl(position, markPrice, quoteToUsd) {
  return roundMoney((markPrice - position.avgEntryPrice) * position.quantity * dirSign(position.side) * quoteToUsd);
}

/**
 * Split an order into the part that reduces an existing opposite position
 * and the part that opens / increases exposure.
 * @param position { side, quantity } | null
 */
export function splitFill(position, side, qty) {
  const dir = sideToDirection(side);
  if (!position || position.quantity === 0 || position.side === dir) return { reduceQty: 0, openQty: qty };
  const reduceQty = Math.min(qty, position.quantity);
  return { reduceQty, openQty: qty - reduceQty };
}

/**
 * Apply one fill to a position.
 *
 * @param position   { side, quantity, avgEntryPrice, marginUsed, realizedPnl, feesPaid } | null
 * @param fill       { side: 'BUY'|'SELL', qty, price, leverage, quoteToUsd, feeBps, qtyDp }
 * @returns {
 *   position:      the resulting open position, or null if it is now flat
 *   closedPosition:the position as it was closed (when the fill closed or flipped it), else null
 *   realizedPnl:   USD realised by this fill (before fees)
 *   fee:           USD fee for this fill
 *   marginReleased:USD of margin freed from the reduced part
 *   marginLocked:  USD of new margin for the opened part
 *   notionalUsd, flipped
 * }
 */
export function applyFill(position, fill) {
  const { side, qty, price, leverage, quoteToUsd, feeBps, qtyDp = 10 } = fill;
  const notionalUsd = roundMoney(qty * price * quoteToUsd);
  const fee = feeFor(notionalUsd, feeBps);
  const { reduceQty, openQty } = splitFill(position, side, qty);

  let realizedPnl = 0;
  let marginReleased = 0;
  let marginLocked = 0;
  let next = position ? { ...position } : null;
  let closedPosition = null;

  if (reduceQty > 0) {
    realizedPnl = roundMoney((price - next.avgEntryPrice) * reduceQty * dirSign(next.side) * quoteToUsd);
    marginReleased = roundMoney(next.marginUsed * (reduceQty / next.quantity));
    next.quantity = roundQty(next.quantity - reduceQty, qtyDp);
    next.marginUsed = roundMoney(next.marginUsed - marginReleased);
    next.realizedPnl = roundMoney((next.realizedPnl ?? 0) + realizedPnl);
    // Fee share for the closing part goes to the position being reduced.
    const reduceFee = openQty > 0 ? roundMoney(fee * (reduceQty / qty)) : fee;
    next.feesPaid = roundMoney((next.feesPaid ?? 0) + reduceFee);
    if (next.quantity <= 0) {
      closedPosition = { ...next, quantity: 0, marginUsed: 0 };
      next = null;
    }
  }

  if (openQty > 0) {
    const openMargin = marginFor(openQty, price, quoteToUsd, leverage);
    marginLocked = openMargin;
    const openFee = reduceQty > 0 ? roundMoney(fee - roundMoney(fee * (reduceQty / qty))) : fee;
    if (next) {
      // Increase in the same direction: weighted-average entry.
      const totalQty = roundQty(next.quantity + openQty, qtyDp);
      next.avgEntryPrice = roundPrice((next.quantity * next.avgEntryPrice + openQty * price) / totalQty);
      next.quantity = totalQty;
      next.marginUsed = roundMoney(next.marginUsed + openMargin);
      next.feesPaid = roundMoney((next.feesPaid ?? 0) + openFee);
    } else {
      next = {
        side: sideToDirection(side),
        quantity: roundQty(openQty, qtyDp),
        avgEntryPrice: roundPrice(price),
        marginUsed: openMargin,
        realizedPnl: 0,
        feesPaid: openFee,
        isNew: true,
      };
    }
  }

  if (next) {
    // Effective leverage of the whole position.
    const posNotional = next.quantity * next.avgEntryPrice * quoteToUsd;
    next.leverage = next.marginUsed > 0 ? Number(Math.max(1, posNotional / next.marginUsed).toFixed(2)) : 1;
  }

  return {
    position: next,
    closedPosition,
    realizedPnl,
    fee,
    marginReleased,
    marginLocked,
    notionalUsd,
    flipped: Boolean(closedPosition && next),
  };
}

/**
 * Margin level = equity / used margin × 100. Below the stop-out level the
 * engine force-closes the worst position. Infinity when no margin is used.
 */
export function marginLevel(equity, marginUsed) {
  return marginUsed > 0 ? (equity / marginUsed) * 100 : Infinity;
}

/** Validate SL/TP against the side and a reference price. Returns an error string or null. */
export function protectionError(side, refPrice, stopLoss, takeProfit) {
  const long = side === 'BUY' || side === 'LONG';
  if (stopLoss !== null && stopLoss !== undefined) {
    if (long && !(stopLoss < refPrice)) return 'Stop-loss must be below the entry price for a buy';
    if (!long && !(stopLoss > refPrice)) return 'Stop-loss must be above the entry price for a sell';
  }
  if (takeProfit !== null && takeProfit !== undefined) {
    if (long && !(takeProfit > refPrice)) return 'Take-profit must be above the entry price for a buy';
    if (!long && !(takeProfit < refPrice)) return 'Take-profit must be below the entry price for a sell';
  }
  return null;
}
