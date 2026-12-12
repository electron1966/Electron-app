import { Router } from 'express';
import { pingDb, query } from '../db/pool.js';
import { config } from '../config/env.js';

const router = Router();

const REQUIRED_TABLES = [
  'users',
  'refresh_tokens',
  'assets',
  'market_candles',
  'watchlist_items',
  'wallets',
  'wallet_transactions',
  'ai_signals',
  'positions',
  'orders',
  'trades',
];

/**
 * GET /api/health/live – process is up (no dependencies). For container liveness probes.
 */
router.get('/live', (req, res) => {
  res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
});

/**
 * GET /api/health – readiness: database reachable, schema present, seed loaded.
 * Responds 200 when ready, 503 otherwise (body always describes each check).
 */
router.get('/', async (req, res) => {
  const checks = {};
  let ready = true;

  try {
    const db = await pingDb();
    checks.database = { ok: true, latencyMs: db.latencyMs, version: db.version, name: db.db };
  } catch (err) {
    ready = false;
    checks.database = { ok: false, error: err.code || 'DB_ERROR' };
  }

  if (checks.database.ok) {
    try {
      const rows = await query(
        `SELECT TABLE_NAME AS name FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = DATABASE()`
      );
      const present = new Set(rows.map((r) => r.name));
      const missing = REQUIRED_TABLES.filter((t) => !present.has(t));
      checks.schema = { ok: missing.length === 0, missing };
      if (missing.length) ready = false;

      if (missing.length === 0) {
        const [c] = await query(
          `SELECT
             (SELECT COUNT(*) FROM assets WHERE is_active = 1) AS assets,
             (SELECT COUNT(*) FROM market_candles)             AS candles,
             (SELECT COUNT(*) FROM users)                      AS users`
        );
        checks.seed = {
          ok: Number(c.assets) > 0 && Number(c.candles) > 0,
          assets: Number(c.assets),
          candles: Number(c.candles),
          users: Number(c.users),
        };
        // An empty database is "up" but not useful: flag it without failing readiness.
      }
    } catch (err) {
      ready = false;
      checks.schema = { ok: false, error: err.code || 'SCHEMA_CHECK_FAILED' };
    }
  }

  res.status(ready ? 200 : 503).json({
    status: ready ? 'ok' : 'degraded',
    env: config.env,
    uptimeSeconds: Math.round(process.uptime()),
    time: new Date().toISOString(),
    marketDataMode: config.market.mode,
    signalEngine: config.signals.engine,
    checks,
  });
});

export default router;
