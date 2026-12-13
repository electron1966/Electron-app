/**
 * MySQL connection options built from DB_* env vars.
 * Shared by the app pool (src/db/pool.js) and scripts/db-init.js, and
 * deliberately independent of src/config/env.js so the DB scripts run
 * before JWT secrets etc. are configured.
 *
 * Auth note: MySQL 8 users default to caching_sha2_password, which needs either
 *   - TLS                         → DB_SSL=true  (optionally DB_SSL_CA=/path/ca.pem), or
 *   - RSA public-key retrieval    → DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true
 * Public-key retrieval over plain TCP is only safe on a trusted network
 * (localhost / docker network). It is refused in production unless
 * DB_TRUSTED_NETWORK=true says the database is only reachable over a private
 * network (a docker-compose network, a hosting platform's private network).
 */
import { readFileSync } from 'node:fs';

const truthy = (v) => ['true', '1', 'yes'].includes(String(v ?? '').toLowerCase());

export function dbConnectionOptions(env = process.env) {
  const opts = {
    host: env.DB_HOST || '127.0.0.1',
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER,
    password: env.DB_PASSWORD ?? '',
    database: env.DB_NAME || 'tradesignal',
    timezone: 'Z',
    charset: 'utf8mb4',
  };

  if (truthy(env.DB_SSL)) {
    opts.ssl = { rejectUnauthorized: true };
    if (env.DB_SSL_CA) opts.ssl.ca = readFileSync(env.DB_SSL_CA, 'utf8');
  }

  if (truthy(env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL)) {
    if (env.NODE_ENV === 'production' && !opts.ssl && !truthy(env.DB_TRUSTED_NETWORK)) {
      throw new Error(
        'DB_ALLOW_PUBLIC_KEY_RETRIEVAL is not allowed in production without DB_SSL=true ' +
          '(or DB_TRUSTED_NETWORK=true when MySQL is only reachable over a private network)'
      );
    }
    opts.allowPublicKeyRetrieval = true;
  }

  return opts;
}
