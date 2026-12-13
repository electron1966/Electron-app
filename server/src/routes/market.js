import { Router } from 'express';
import { riskEngineStats } from '../services/trading/riskEngine.js';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler, notFound } from '../utils/errors.js';
import { query } from '../db/pool.js';
import { TIMEFRAMES, fromUrlSymbol } from '../utils/numbers.js';
import { marketService } from '../services/market/marketService.js';

const router = Router();

const symbolParam = z.object({
  symbol: z
    .string()
    .regex(/^[A-Za-z]{2,10}[-_][A-Za-z]{2,10}$/, 'Use a URL symbol like BTC-USD')
    .transform(fromUrlSymbol),
});

const assetOr404 = (symbol) => {
  const asset = marketService.getAsset(symbol);
  if (!asset) throw notFound(`Unknown symbol ${symbol}`);
  return asset;
};

const publicAsset = (a) => ({
  symbol: a.symbol,
  urlSymbol: a.urlSymbol,
  assetType: a.assetType,
  baseCurrency: a.baseCurrency,
  quoteCurrency: a.quoteCurrency,
  displayName: a.displayName,
  pricePrecision: a.pricePrecision,
  qtyPrecision: a.qtyPrecision,
  pipSize: a.pipSize,
  tickSize: a.tickSize,
  qtyStep: a.qtyStep,
  minQty: a.minQty,
  maxQty: a.maxQty,
  contractSize: a.contractSize,
  maxLeverage: a.maxLeverage,
  quote: marketService.getQuote(a.id),
});

/** GET /api/market/assets?type=CRYPTO|FOREX – tradable pairs with live quotes. */
router.get(
  '/assets',
  validate({ query: z.object({ type: z.enum(['CRYPTO', 'FOREX']).optional() }) }),
  (req, res) => {
    res.json({ items: marketService.getAssets(req.valid.query).map(publicAsset) });
  }
);

/** GET /api/market/assets/:symbol */
router.get('/assets/:symbol', validate({ params: symbolParam }), (req, res, next) => {
  try {
    res.json(publicAsset(assetOr404(req.valid.params.symbol)));
  } catch (err) {
    next(err);
  }
});

/** GET /api/market/quotes – all current quotes (same data the WebSocket streams). */
router.get('/quotes', (req, res) => {
  res.json({ items: marketService.getQuotes() });
});

/** GET /api/market/candles/:symbol?timeframe=1h&limit=300&before=<unix s> */
router.get(
  '/candles/:symbol',
  validate({
    params: symbolParam,
    query: z.object({
      timeframe: z.enum(TIMEFRAMES).default('1h'),
      limit: z.coerce.number().int().min(1).max(1000).default(300),
      before: z.coerce.number().int().positive().optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const asset = assetOr404(req.valid.params.symbol);
    const { timeframe, limit, before } = req.valid.query;
    const candles = await marketService.getCandles(asset.id, timeframe, { limit, before });
    res.json({ symbol: asset.symbol, timeframe, candles });
  })
);

/** GET /api/market/status – data source per asset, provider health. */
router.get('/status', (req, res) => {
  res.json({ ...marketService.getStatus(), riskEngine: riskEngineStats() });
});

// ───────────── Watchlist (per user) ─────────────
router.get(
  '/watchlist',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT a.symbol FROM watchlist_items w JOIN assets a ON a.id = w.asset_id
        WHERE w.user_id = ? AND a.is_active = 1 ORDER BY w.sort_order, a.symbol`,
      [req.user.id]
    );
    const items = rows.map((r) => marketService.getAsset(r.symbol)).filter(Boolean).map(publicAsset);
    res.json({ items });
  })
);

router.put(
  '/watchlist/:symbol',
  requireAuth,
  validate({ params: symbolParam }),
  asyncHandler(async (req, res) => {
    const asset = assetOr404(req.valid.params.symbol);
    await query(
      `INSERT INTO watchlist_items (user_id, asset_id, sort_order)
       SELECT ?, ?, COALESCE(MAX(sort_order), 0) + 10 FROM watchlist_items WHERE user_id = ?
       ON DUPLICATE KEY UPDATE user_id = user_id`,
      [req.user.id, asset.id, req.user.id]
    );
    res.status(204).end();
  })
);

router.delete(
  '/watchlist/:symbol',
  requireAuth,
  validate({ params: symbolParam }),
  asyncHandler(async (req, res) => {
    const asset = assetOr404(req.valid.params.symbol);
    await query('DELETE FROM watchlist_items WHERE user_id = ? AND asset_id = ?', [req.user.id, asset.id]);
    res.status(204).end();
  })
);

export default router;
