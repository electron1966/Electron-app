import http from 'node:http';
import { config } from './config/env.js';
import { createApp } from './app.js';
import { clientDistDir } from './staticClient.js';
import { pingDb, closePool } from './db/pool.js';
import { marketService } from './services/market/marketService.js';
import { startSignalMaintenance, stopSignalMaintenance } from './services/signals/signalService.js';
import { attachMarketSocket } from './ws/marketSocket.js';
import { startRiskEngine, stopRiskEngine } from './services/trading/riskEngine.js';

const app = createApp();
const server = http.createServer(app);
const wss = attachMarketSocket(server);

const MARKET_RETRY_MS = 10_000;

/** Market data needs the database; keep retrying until it is reachable. */
async function startMarket() {
  try {
    await marketService.start();
    startSignalMaintenance();
    startRiskEngine();
  } catch (err) {
    console.error(`[market] could not start (${err.code || err.message}); retrying in ${MARKET_RETRY_MS / 1000}s`);
    setTimeout(startMarket, MARKET_RETRY_MS).unref();
  }
}

async function start() {
  try {
    const db = await pingDb();
    console.log(`[db] connected to ${db.db} on MySQL ${db.version} (${db.latencyMs} ms)`);
  } catch (err) {
    // Start anyway so /api/health can report the problem; log a clear hint.
    console.error(`[db] cannot reach MySQL (${err.code || err.message}). Check DB_* in server/.env, then run: npm run db:init`);
  }

  server.listen(config.port, () => {
    console.log(`[api] TradeSignal AI listening on http://localhost:${config.port} (${config.env}), WebSocket at /ws`);
    const dist = clientDistDir();
    console.log(dist ? `[web] serving the client from ${dist} at http://localhost:${config.port}/` : '[web] client not built (run "npm run build" in client/) – API only');
  });
  await startMarket();
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[api] ${signal} received, shutting down…`);
  stopSignalMaintenance();
  stopRiskEngine();
  for (const ws of wss.clients) ws.close(1001, 'Server shutting down');
  wss.close();
  server.close(async () => {
    await marketService.stop().catch(() => {});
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
