import { Router } from 'express';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { validate } from '../middleware/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler } from '../utils/errors.js';
import { orderSchema, symbolSchema } from '../services/trading/validation.js';
import { placeOrder, previewOrder, cancelOrder, getOrder } from '../services/trading/executionEngine.js';
import { listOrders } from '../services/trading/portfolioService.js';

const router = Router();
router.use(requireAuth);

const DISCLAIMER = 'Paper trading with simulated funds. Nothing here is financial advice.';

const orderLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  keyGenerator: (req) => `user:${req.user.id}`,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many orders, slow down' },
});

const idParam = z.object({ id: z.coerce.number().int().positive() });

/**
 * POST /api/orders
 * { symbol, side, type, quantity, limitPrice?, timeInForce?, leverage?,
 *   stopLoss?, takeProfit?, clientOrderId?, signalId?, confirmed? }
 * 201 with { order, trades, position } – or 200 when clientOrderId matched an existing order.
 */
router.post(
  '/',
  orderLimiter,
  validate({ body: orderSchema }),
  asyncHandler(async (req, res) => {
    const result = await placeOrder(req.user.id, req.valid.body);
    res.status(result.idempotent ? 200 : 201).json({ ...result, disclaimer: DISCLAIMER });
  })
);

/** POST /api/orders/preview – same body; returns cost, margin, fee and rejection reasons. Writes nothing. */
router.post(
  '/preview',
  validate({ body: orderSchema }),
  asyncHandler(async (req, res) => {
    res.json(await previewOrder(req.user.id, req.valid.body));
  })
);

/** GET /api/orders?status=&symbol=&limit=&cursor= */
router.get(
  '/',
  validate({
    query: z.object({
      status: z.enum(['PENDING', 'OPEN', 'FILLED', 'CANCELLED', 'REJECTED', 'EXPIRED']).optional(),
      symbol: symbolSchema.optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
      cursor: z.coerce.number().int().positive().optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    res.json(await listOrders(req.user.id, req.valid.query));
  })
);

/** GET /api/orders/:id – order + fills + position */
router.get(
  '/:id',
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    res.json(await getOrder(req.user.id, req.valid.params.id));
  })
);

/** DELETE /api/orders/:id – cancel an OPEN limit order */
router.delete(
  '/:id',
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    res.json(await cancelOrder(req.user.id, req.valid.params.id));
  })
);

export default router;
