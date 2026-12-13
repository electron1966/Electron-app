/**
 * Order input: request schemas (shape) + per-asset trading rules (values).
 * The zod schemas only check types and ranges; checkOrderRules() applies the
 * asset's quantity step, min/max size, tick size and leverage cap.
 */
import { z } from 'zod';
import { fromUrlSymbol, roundToTick } from '../../utils/numbers.js';
import { isMultipleOf } from './positionMath.js';
import { unprocessable } from '../../utils/errors.js';
import { config } from '../../config/env.js';

const positive = z.coerce.number().finite().positive();
const optionalLevel = positive.nullable().optional();

export const symbolSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{2,10}[-/_][A-Za-z]{2,10}$/, 'Use a pair like BTC-USD or EUR/USD')
  .transform(fromUrlSymbol);

export const orderSchema = z
  .object({
    symbol: symbolSchema,
    side: z.enum(['BUY', 'SELL']),
    type: z.enum(['MARKET', 'LIMIT']),
    quantity: positive,
    limitPrice: positive.optional(),
    timeInForce: z.enum(['GTC', 'IOC']).default('GTC'),
    leverage: z.coerce.number().int().min(1).max(500).optional(),
    stopLoss: optionalLevel,
    takeProfit: optionalLevel,
    clientOrderId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Letters, digits, - and _ only (max 64)')
      .optional(),
    signalId: z.coerce.number().int().positive().optional(),
    /** Must be true when the order comes from an AI signal (the user reviewed it). */
    confirmed: z.boolean().optional(),
  })
  .strict()
  .superRefine((o, ctx) => {
    if (o.type === 'LIMIT' && o.limitPrice === undefined) {
      ctx.addIssue({ code: 'custom', path: ['limitPrice'], message: 'Required for LIMIT orders' });
    }
    if (o.type === 'MARKET' && o.limitPrice !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['limitPrice'], message: 'Not allowed for MARKET orders' });
    }
  });

export const protectionSchema = z
  .object({ stopLoss: optionalLevel, takeProfit: optionalLevel })
  .strict()
  .refine((o) => o.stopLoss !== undefined || o.takeProfit !== undefined, 'Provide stopLoss and/or takeProfit (null clears)');

export const closeSchema = z.object({ quantity: positive.optional() }).strict();

const fail = (code, message, field) => unprocessable(code, message, field ? [{ path: field, message }] : undefined);

/** Validate a quantity against the asset's step and size limits. */
export function checkQuantity(asset, qty, field = 'body.quantity') {
  if (!isMultipleOf(qty, asset.qtyStep)) {
    throw fail('INVALID_QUANTITY', `${asset.symbol} quantity must be a multiple of ${asset.qtyStep}`, field);
  }
  if (qty < asset.minQty) throw fail('INVALID_QUANTITY', `Minimum ${asset.symbol} quantity is ${asset.minQty}`, field);
  if (asset.maxQty && qty > asset.maxQty) {
    throw fail('INVALID_QUANTITY', `Maximum ${asset.symbol} quantity is ${asset.maxQty}`, field);
  }
}

/**
 * Apply the asset rules to a parsed order. Returns normalised values:
 * { leverage, limitPrice, stopLoss, takeProfit } (SL/TP rounded to the tick).
 */
export function checkOrderRules(asset, o, { reduceOnly = false } = {}) {
  // Closing a whole position is allowed even if what's left is below the minimum size.
  if (!reduceOnly) checkQuantity(asset, o.quantity);

  if (o.type === 'LIMIT' && !isMultipleOf(o.limitPrice, asset.tickSize)) {
    throw fail('INVALID_PRICE', `${asset.symbol} prices must be a multiple of ${asset.tickSize}`, 'body.limitPrice');
  }

  const isSpot = asset.maxLeverage <= 1;
  let leverage = o.leverage ?? (isSpot ? 1 : Math.min(config.trading.defaultFxLeverage, asset.maxLeverage));
  if (leverage > asset.maxLeverage) {
    throw fail(
      'LEVERAGE_TOO_HIGH',
      isSpot ? `${asset.symbol} is traded spot (no leverage)` : `Maximum leverage for ${asset.symbol} is ${asset.maxLeverage}x`,
      'body.leverage'
    );
  }
  leverage = Math.max(1, leverage);

  const level = (v) => (v === null || v === undefined ? v : roundToTick(v, asset.tickSize, asset.pricePrecision));
  return {
    leverage,
    limitPrice: o.type === 'LIMIT' ? o.limitPrice : null,
    stopLoss: level(o.stopLoss),
    takeProfit: level(o.takeProfit),
  };
}
