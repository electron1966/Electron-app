import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, notFound } from '../utils/errors.js';
import { symbolSchema, protectionSchema, closeSchema } from '../services/trading/validation.js';
import { closePosition, updatePositionProtection } from '../services/trading/executionEngine.js';
import {
  getSummary,
  listPositions,
  getPosition,
  listTrades,
  listTransactions,
} from '../services/trading/portfolioService.js';

const router = Router();
router.use(requireAuth);

const idParam = z.object({ id: z.coerce.number().int().positive() });
const paging = {
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.coerce.number().int().positive().optional(),
};

/** GET /api/portfolio/summary – balance, equity, margin, P&L, return */
router.get(
  '/summary',
  asyncHandler(async (req, res) => {
    res.json(await getSummary(req.user.id));
  })
);

/** GET /api/portfolio/positions?status=OPEN|CLOSED&symbol=&limit=&cursor= */
router.get(
  '/positions',
  validate({
    query: z.object({ status: z.enum(['OPEN', 'CLOSED']).default('OPEN'), symbol: symbolSchema.optional(), ...paging }),
  }),
  asyncHandler(async (req, res) => {
    res.json(await listPositions(req.user.id, req.valid.query));
  })
);

/** GET /api/portfolio/positions/:id – position + its fills */
router.get(
  '/positions/:id',
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    const out = await getPosition(req.user.id, req.valid.params.id);
    if (!out) throw notFound('Position not found');
    res.json(out);
  })
);

/** PATCH /api/portfolio/positions/:id { stopLoss?, takeProfit? } – null clears a level */
router.patch(
  '/positions/:id',
  validate({ params: idParam, body: protectionSchema }),
  asyncHandler(async (req, res) => {
    res.json({ position: await updatePositionProtection(req.user.id, req.valid.params.id, req.valid.body) });
  })
);

/** POST /api/portfolio/positions/:id/close { quantity? } – market close, all or part */
router.post(
  '/positions/:id/close',
  validate({ params: idParam, body: closeSchema }),
  asyncHandler(async (req, res) => {
    res.status(201).json(await closePosition(req.user.id, req.valid.params.id, { quantity: req.valid.body.quantity }));
  })
);

/** GET /api/portfolio/trades?symbol=&limit=&cursor= – fill history */
router.get(
  '/trades',
  validate({ query: z.object({ symbol: symbolSchema.optional(), ...paging }) }),
  asyncHandler(async (req, res) => {
    res.json(await listTrades(req.user.id, req.valid.query));
  })
);

/** GET /api/portfolio/transactions?type=&limit=&cursor= – wallet ledger */
router.get(
  '/transactions',
  validate({
    query: z.object({
      type: z
        .enum(['DEPOSIT', 'WITHDRAWAL', 'TRADE_DEBIT', 'TRADE_CREDIT', 'FEE', 'REALIZED_PNL', 'RESERVE', 'RELEASE', 'ADJUSTMENT'])
        .optional(),
      ...paging,
    }),
  }),
  asyncHandler(async (req, res) => {
    res.json(await listTransactions(req.user.id, req.valid.query));
  })
);

export default router;
