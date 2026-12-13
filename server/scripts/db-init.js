#!/usr/bin/env node
/**
 * Safe database initialiser.
 *
 *   npm run db:init            create the database if needed, apply schema.sql, then seed.sql
 *   npm run db:init -- --schema-only
 *   npm run db:seed            seed.sql only (tables must exist)
 *   npm run db:reset           DROP all app tables, then schema + seed  (asks for confirmation)
 *
 * Flags
 *   --schema-only   apply schema.sql, skip seed
 *   --seed-only     apply seed.sql, skip schema
 *   --reset         drop this app's tables first (never the whole database)
 *   --yes           skip the interactive confirmation for --reset
 *   --wait          retry the connection for up to DB_WAIT_SECONDS (default 90) –
 *                   for containers that start before MySQL is ready
 *   --seed-if-empty apply seed.sql only if it has never completed. Used on
 *                   every container start: the sample candles are timed from
 *                   NOW(), so re-seeding a live database would drop sample bars
 *                   into any gap in its real price history.
 *
 * SEED_DEMO_USER=false leaves out the demo login (a public site should not ship
 * an account whose password is in the README).
 *
 * Safety
 *   - schema.sql / seed.sql are idempotent, so init and seed can be re-run.
 *   - --reset only drops the tables this app owns, inside DB_NAME.
 *   - --reset is refused when NODE_ENV=production unless ALLOW_DB_RESET=true.
 *   - multipleStatements is enabled ONLY on this script's private connection,
 *     which executes our own trusted SQL files – never on the app's pool.
 */
import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { dbConnectionOptions } from '../src/db/connectionOptions.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_DIR = path.resolve(__dirname, '../db');

// Drop order respects foreign keys (children first).
const APP_TABLES = [
  'trades',
  'orders',
  'positions',
  'ai_signals',
  'wallet_transactions',
  'wallets',
  'watchlist_items',
  'market_candles',
  'assets',
  'refresh_tokens',
  'users',
];

const args = new Set(process.argv.slice(2));
const flags = {
  schemaOnly: args.has('--schema-only'),
  seedOnly: args.has('--seed-only'),
  reset: args.has('--reset'),
  yes: args.has('--yes') || args.has('-y'),
  wait: args.has('--wait'),
  seedIfEmpty: args.has('--seed-if-empty'),
};
const seedDemoUser = !['false', '0', 'no'].includes(String(process.env.SEED_DEMO_USER ?? '').toLowerCase());
const DEMO_START = '-- ─── Demo user';
const DEMO_END = '-- ─── Sample OHLCV candles';

function fail(msg) {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
}

if (flags.schemaOnly && flags.seedOnly) fail('Use either --schema-only or --seed-only, not both.');
if (flags.reset && flags.seedOnly) fail('--reset drops tables, so it cannot be combined with --seed-only.');
if (flags.seedIfEmpty && (flags.schemaOnly || flags.seedOnly)) fail('--seed-if-empty cannot be combined with --schema-only or --seed-only.');

let db;
try {
  db = dbConnectionOptions();
} catch (err) {
  fail(err.message);
}

if (!db.user) fail('DB_USER is not set. Copy server/.env.example to server/.env and fill in the DB_* values.');
if (!/^[A-Za-z0-9_]+$/.test(db.database)) fail('DB_NAME may only contain letters, digits and underscores.');

const isProd = process.env.NODE_ENV === 'production';
if (flags.reset && isProd && process.env.ALLOW_DB_RESET !== 'true') {
  fail('Refusing to --reset with NODE_ENV=production. Set ALLOW_DB_RESET=true if you really mean it.');
}

async function confirm(question) {
  if (flags.yes) return true;
  if (!process.stdin.isTTY) fail('--reset needs confirmation; re-run with --yes in non-interactive shells.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(question);
  rl.close();
  return answer.trim() === db.database;
}

/** seed.sql without the demo user, wallet and watchlist (the block between two section markers). */
function withoutDemoUser(sql) {
  const start = sql.indexOf(DEMO_START);
  const end = sql.indexOf(DEMO_END);
  if (start < 0 || end < start) fail('seed.sql has no demo-user section markers; cannot apply SEED_DEMO_USER=false');
  return sql.slice(0, start) + sql.slice(end);
}

async function runSqlFile(conn, file) {
  let sql = await readFile(path.join(DB_DIR, file), 'utf8');
  if (file === 'seed.sql' && !seedDemoUser) sql = withoutDemoUser(sql);
  const started = Date.now();
  await conn.query(sql);
  console.log(`✔ applied ${file} (${Date.now() - started} ms)`);
}

/**
 * Idempotent upgrades for databases created by an earlier version of
 * schema.sql (CREATE TABLE IF NOT EXISTS does not alter existing tables).
 */
async function migrate(conn) {
  // Phase 3: wallets.reserved may exceed balance under leverage.
  const [rows] = await conn.query(
    `SELECT CHECK_CLAUSE AS clause FROM information_schema.CHECK_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'ck_wallet_amounts'`
  );
  if (rows[0] && /reserved`?\s*<=\s*`?balance/i.test(rows[0].clause)) {
    await conn.query('ALTER TABLE wallets DROP CHECK ck_wallet_amounts');
    await conn.query('ALTER TABLE wallets ADD CONSTRAINT ck_wallet_amounts CHECK (balance >= 0 AND reserved >= 0)');
    console.log('✔ migrated wallets.ck_wallet_amounts');
  }
}

function reportConnectError(err) {
  const hint =
    err.code === 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED'
      ? '\n  MySQL 8 auth needs TLS or key retrieval: set DB_SSL=true, or for a local/dev server' +
        '\n  DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true (see server/.env.example).'
      : '';
  fail(`Cannot connect to MySQL: ${err.code || ''} ${err.message.split('. ')[0]}${hint}`);
}

async function main() {
  console.log(`→ MySQL ${db.user}@${db.host}:${db.port}, database "${db.database}"`);

  // 1. Server-level connection (no default DB) to create the database if needed.
  let conn;
  const { database: _omit, ...serverOpts } = db;
  const waitUntil = Date.now() + Number(process.env.DB_WAIT_SECONDS || 90) * 1000;
  for (;;) {
    try {
      conn = await mysql.createConnection({ ...serverOpts, multipleStatements: true });
      break;
    } catch (err) {
      const retryable = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNRESET', 'PROTOCOL_CONNECTION_LOST'];
      if (flags.wait && retryable.includes(err.code) && Date.now() < waitUntil) {
        console.log(`… MySQL not reachable yet (${err.code}); retrying in 3s`);
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      reportConnectError(err);
    }
  }

  try {
    const [[{ version }]] = await conn.query('SELECT VERSION() AS version');
    const [major, minor, patch] = version.split(/[.-]/).map(Number);
    if (/mariadb/i.test(version) || major < 8 || (major === 8 && minor === 0 && patch < 19)) {
      fail(`MySQL 8.0.19+ is required (found ${version}).`);
    }

    const dbId = mysql.escapeId(db.database);
    try {
      await conn.query(`CREATE DATABASE IF NOT EXISTS ${dbId} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    } catch (err) {
      // A restricted user may not be allowed to CREATE DATABASE; fine if it already exists.
      if (err.code !== 'ER_DBACCESS_DENIED_ERROR' && err.code !== 'ER_ACCESS_DENIED_ERROR') throw err;
      console.warn(`! could not create database (${err.code}); assuming it already exists`);
    }
    await conn.query(`USE ${dbId}`);
    await conn.query("SET time_zone = '+00:00'");

    if (flags.reset) {
      const ok = await confirm(
        `\n⚠  This DROPS all TradeSignal tables in "${db.database}" (${APP_TABLES.length} tables, all data).\n` +
          `   Type the database name to confirm: `
      );
      if (!ok) fail('Confirmation did not match. Nothing was dropped.');
      await conn.query('SET FOREIGN_KEY_CHECKS = 0');
      for (const t of APP_TABLES) {
        await conn.query(`DROP TABLE IF EXISTS ${mysql.escapeId(t)}`);
      }
      await conn.query('SET FOREIGN_KEY_CHECKS = 1');
      console.log(`✔ dropped ${APP_TABLES.length} tables`);
    }

    if (!flags.seedOnly) {
      await runSqlFile(conn, 'schema.sql');
      await migrate(conn);
    }
    let seed = !flags.schemaOnly;
    if (seed && flags.seedIfEmpty) {
      // The SEED candles are inserted by seed.sql's last statement, so their
      // presence means an earlier seed ran to the end (a half-applied one is re-run).
      const [[{ done }]] = await conn.query(
        "SELECT EXISTS(SELECT 1 FROM market_candles WHERE source = 'SEED') AS done"
      );
      seed = !Number(done);
      if (!seed) console.log('✔ seed skipped (already applied)');
    }
    if (seed) await runSqlFile(conn, 'seed.sql');

    const [[counts]] = await conn.query(
      `SELECT (SELECT COUNT(*) FROM assets)         AS assets,
              (SELECT COUNT(*) FROM market_candles) AS candles,
              (SELECT COUNT(*) FROM users)          AS users,
              (SELECT COUNT(*) FROM wallets)        AS wallets`
    );
    console.log(
      `\nDatabase ready: ${counts.assets} assets, ${counts.candles} candles, ` +
        `${counts.users} users, ${counts.wallets} wallets.`
    );
    if (seed && seedDemoUser) console.log('Demo login: demo@tradesignal.local / Demo@12345');
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE' && flags.seedOnly) {
      fail(`Tables are missing – run "npm run db:init" first. (${err.message})`);
    }
    fail(`${err.code || 'ERROR'}: ${err.sqlMessage || err.message}`);
  } finally {
    await conn.end().catch(() => {});
  }
}

main();
