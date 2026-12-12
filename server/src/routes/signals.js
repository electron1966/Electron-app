import { Router } from 'express';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { validate } from '../middleware/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler } from '../utils/errors.js';
import { TIMEFRAMES, fromUrlSymbol } from '../utils/numbers.js';
import { generateSignal, listSignals, getSignal } from '../services/signals/signalService.js';

const router = Router();
router.use(requireAuth);

const symbol = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{2,10}[-/_][A-Za-z]{2,10}$/, 'Use a pair like BTC-USD or EUR/USD')
  .transform(fromUrlSymbol);
const timeframe = z.enum(TIMEFRAMES);

// Analysis (and LLM calls) cost money: cap per user.
const generateLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 30,
  keyGenerator: (req) => `user:${req.user.id}`,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Signal generation limit reached, try again in a few minutes' },
});

/**
 * POST /api/signals/generate  { symbol, timeframe, force? }
 * Returns 201 with a new signal, or 200 with a recent one (reused: true)
 * unless force=true.
 */
router.post(
  '/generate',
  generateLimiter,
  validate({ body: z.object({ symbol, timeframe, force: z.boolean().default(false) }).strict() }),
  asyncHandler(async (req, res) => {
    const { symbol: sym, timeframe: tf, force } = req.valid.body;
    const result = await generateSignal({ symbol: sym, timeframe: tf, userId: req.user.id, force });
    res.status(result.reused ? 200 : 201).json({
      ...result,
      disclaimer:
        'AI signals are generated from technical indicators for informational and educational purposes only. They are not financial advice.',
    });
  })
);

/** GET /api/signals?symbol=&timeframe=&direction=&status=&mine=&limit=&cursor= */
router.get(
  '/',
  validate({
    query: z.object({
      symbol: symbol.optional(),
      timeframe: timeframe.optional(),
      direction: z.enum(['BUY', 'SELL', 'HOLD']).optional(),
      status: z.enum(['ACTIVE', 'EXPIRED', 'HIT_TP', 'HIT_SL', 'INVALIDATED']).optional(),
      mine: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      cursor: z.coerce.number().int().positive().optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { cursor, ...filters } = req.valid.query;
    res.json(await listSignals({ ...filters, beforeId: cursor, userId: req.user.id }));
  })
);

/** GET /api/signals/:id */
router.get(
  '/:id',
  validate({ params: z.object({ id: z.coerce.number().int().positive() }) }),
  asyncHandler(async (req, res) => {
    res.json(await getSignal(req.valid.params.id));
  })
);

export default router;
