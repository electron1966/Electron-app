/**
 * Client-side order estimates (instant feedback while typing). The server
 * re-validates and its /orders/preview is authoritative; these mirror
 * server/src/services/trading/positionMath.js and validation.js.
 */
const EPS = 1e-7;
export const isMultipleOf = (value, step) => Math.abs(value / step - Math.round(value / step)) < EPS;
export const isSpot = (asset) => asset.maxLeverage <= 1;

/** USD per unit of the asset's quote currency, from live quotes keyed by symbol. */
export function quoteToUsd(asset, quotes) {
  const c = asset.quoteCurrency;
  if (c === 'USD') return 1;
  const direct = quotes[`${c}/USD`];
  if (direct) return direct.price;
  const inverse = quotes[`USD/${c}`];
  if (inverse) return 1 / inverse.price;
  return null;
}

/** Mark price for unrealised P&L: what the position would close at. */
export const markPrice = (side, quote) => (side === 'LONG' ? quote.bid : quote.ask);

export function unrealizedPnl(position, quote, q2u) {
  if (!quote || !q2u) return null;
  const dir = position.side === 'LONG' ? 1 : -1;
  return (markPrice(position.side, quote) - position.avgEntryPrice) * position.quantity * dir * q2u;
}

/**
 * Estimate cost of an order. `position` is the user's open position in this asset (or null).
 * Returns { price, notional, notionalUsd, margin, fee, total, reduceQty, openQty }.
 */
export function estimateOrder({ asset, quote, q2u, side, type, quantity, limitPrice, leverage, feeBps, position }) {
  if (!quote || !q2u || !(quantity > 0)) return null;
  const marketPx = side === 'BUY' ? quote.ask : quote.bid;
  const marketable = type === 'MARKET' || (limitPrice > 0 && (side === 'BUY' ? limitPrice >= quote.ask : limitPrice <= quote.bid));
  const px = marketable ? marketPx : limitPrice;
  if (!(px > 0)) return null;
  const dir = side === 'BUY' ? 'LONG' : 'SHORT';
  const reduceQty = position && position.side !== dir ? Math.min(quantity, position.quantity) : 0;
  const openQty = quantity - reduceQty;
  const notionalUsd = quantity * px * q2u;
  const lev = isSpot(asset) ? 1 : leverage;
  const margin = (openQty * px * q2u) / lev;
  const fee = (notionalUsd * feeBps) / 10_000;
  return { price: px, marketable, notional: quantity * px, notionalUsd, margin, fee, total: margin + fee, reduceQty, openQty };
}

/** Field-level validation messages, keyed like the form fields. */
export function validateOrder({ asset, quote, side, type, quantity, limitPrice, leverage, stopLoss, takeProfit, position, estimate, freeMargin }) {
  const e = {};
  if (!(quantity > 0)) e.quantity = 'Enter a quantity';
  else if (!isMultipleOf(quantity, asset.qtyStep)) e.quantity = `Must be a multiple of ${asset.qtyStep}`;
  else if (quantity < asset.minQty) e.quantity = `Minimum is ${asset.minQty}`;
  else if (asset.maxQty && quantity > asset.maxQty) e.quantity = `Maximum is ${asset.maxQty}`;

  if (type === 'LIMIT') {
    if (!(limitPrice > 0)) e.limitPrice = 'Enter a limit price';
    else if (!isMultipleOf(limitPrice, asset.tickSize)) e.limitPrice = `Must be a multiple of ${asset.tickSize}`;
  }
  if (!isSpot(asset) && (!(leverage >= 1) || leverage > asset.maxLeverage)) e.leverage = `1–${asset.maxLeverage}×`;

  if (isSpot(asset) && side === 'SELL' && quantity > 0) {
    const held = position?.side === 'LONG' ? position.quantity : 0;
    if (quantity > held + EPS) e.quantity = held ? `You hold ${held} – spot can't be sold short` : `You don't hold any ${asset.baseCurrency} (spot can't be sold short)`;
  }

  const ref = type === 'LIMIT' ? limitPrice : quote ? (side === 'BUY' ? quote.ask : quote.bid) : null;
  if (ref > 0) {
    const long = side === 'BUY';
    if (stopLoss > 0 && (long ? stopLoss >= ref : stopLoss <= ref)) e.stopLoss = long ? 'Must be below the entry price' : 'Must be above the entry price';
    if (takeProfit > 0 && (long ? takeProfit <= ref : takeProfit >= ref)) e.takeProfit = long ? 'Must be above the entry price' : 'Must be below the entry price';
  }
  if ((stopLoss > 0 || takeProfit > 0) && estimate && estimate.openQty === 0) {
    e.stopLoss = e.stopLoss ?? 'SL/TP only apply when the order opens or adds to a position';
  }
  if (estimate && freeMargin !== undefined && estimate.openQty > 0 && estimate.total > freeMargin + 1e-6) {
    e.funds = `Needs ${estimate.total.toFixed(2)} USD free margin; you have ${Math.max(0, freeMargin).toFixed(2)}`;
  }
  return e;
}
