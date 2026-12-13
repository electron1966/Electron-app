/**
 * MySQL connection pool + helpers.
 *
 * - All queries go through parameter placeholders (`?` / `:name`): never
 *   build SQL by string-concatenating user input.
 * - DECIMAL columns come back as strings (mysql2 default) so money and
 *   prices keep full precision; convert deliberately where arithmetic happens.
 * - Every connection runs in UTC.
 */
import mysql from 'mysql2/promise';
import { config } from '../config/env.js';
import { dbConnectionOptions } from './connectionOptions.js';

export const pool = mysql.createPool({
  ...dbConnectionOptions(),
  connectionLimit: config.db.connectionLimit,
  waitForConnections: true,
  queueLimit: 0,
  dateStrings: false,
  supportBigNumbers: true,
  bigNumberStrings: false,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10_000,
});

// Make sure the *server-side* session time zone is UTC too, so NOW(),
// CURRENT_TIMESTAMP and FROM_UNIXTIME() agree with the JS side.
pool.on('connection', (conn) => {
  conn.query("SET time_zone = '+00:00'");
});

/** Run a parameterised query and return the rows. */
export async function query(sql, params = []) {
  const [rows] = await pool.execute(sql, params);
  return rows;
}

/** Run a parameterised query and return the first row (or null). */
export async function queryOne(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0] ?? null;
}

/**
 * Run `fn(conn)` inside a transaction (BEGIN / COMMIT / ROLLBACK).
 * The callback receives a dedicated connection; use `conn.execute(...)`
 * for every statement that must be part of the unit of work.
 * Any thrown error rolls the whole transaction back and is re-thrown.
 * Deadlocks / lock-wait timeouts are retried (the callback must therefore
 * be safe to run again – do side effects such as events after commit).
 *
 *   const order = await withTransaction(async (conn) => {
 *     const [[wallet]] = await conn.execute('SELECT ... FOR UPDATE', [userId]);
 *     ...
 *     return result;
 *   });
 */
const RETRYABLE = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);

export async function withTransaction(fn, { isolationLevel = 'REPEATABLE READ', retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await runTransaction(fn, isolationLevel);
    } catch (err) {
      // InnoDB picked this transaction as a deadlock victim: it was rolled
      // back in full, so running it again from the start is safe.
      if (!RETRYABLE.has(err.code) || attempt >= retries) throw err;
      await new Promise((r) => setTimeout(r, 20 + Math.random() * 80));
    }
  }
}

async function runTransaction(fn, isolationLevel) {
  const conn = await pool.getConnection();
  try {
    await conn.query(`SET TRANSACTION ISOLATION LEVEL ${isolationLevel}`);
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch {
      /* connection may already be broken; the original error matters more */
    }
    throw err;
  } finally {
    conn.release();
  }
}

/** Cheap connectivity probe used by the health check. */
export async function pingDb() {
  const started = process.hrtime.bigint();
  const [rows] = await pool.query('SELECT VERSION() AS version, DATABASE() AS db, UTC_TIMESTAMP() AS now');
  const latencyMs = Number(process.hrtime.bigint() - started) / 1e6;
  return { ...rows[0], latencyMs: Math.round(latencyMs * 10) / 10 };
}

export async function closePool() {
  await pool.end();
}
