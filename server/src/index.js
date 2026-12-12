import http from 'node:http';
import { config } from './config/env.js';
import { createApp } from './app.js';
import { pingDb, closePool } from './db/pool.js';

const app = createApp();
const server = http.createServer(app);

async function start() {
  try {
    const db = await pingDb();
    console.log(`[db] connected to ${db.db} on MySQL ${db.version} (${db.latencyMs} ms)`);
  } catch (err) {
    // Start anyway so /api/health can report the problem; log a clear hint.
    console.error(`[db] cannot reach MySQL (${err.code || err.message}). Check DB_* in server/.env, then run: npm run db:init`);
  }

  server.listen(config.port, () => {
    console.log(`[api] TradeSignal AI listening on http://localhost:${config.port} (${config.env})`);
  });
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[api] ${signal} received, shutting down…`);
  server.close(async () => {
    await closePool().catch(() => {});
    process.exit(0);
  });
  // Force-exit if connections don't drain in time.
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  console.error('[api] unhandled promise rejection:', reason);
});

start();
