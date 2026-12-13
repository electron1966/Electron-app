/**
 * Authentication: password hashing, JWT access tokens, and rotating opaque
 * refresh tokens (stored only as HMAC-SHA256 hashes).
 *
 * Refresh-token reuse detection: presenting a token that was already rotated
 * (revoked) means it was probably stolen, so every session of that user is
 * revoked and the caller must log in again.
 */
import { createHmac, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config/env.js';
import { query, queryOne, withTransaction } from '../db/pool.js';
import { AppError, conflict, unauthorized, forbidden } from '../utils/errors.js';

export const REFRESH_COOKIE = 'ts_refresh';

// Used so login takes the same time whether or not the email exists.
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser-not-a-real-password', 10);

const DEFAULT_WATCHLIST = ['BTC/USD', 'ETH/USD', 'EUR/USD'];

const hashRefreshToken = (token) => createHmac('sha256', config.auth.refreshSecret).update(token).digest('hex');

export function signAccessToken(user) {
  return jwt.sign({ sub: String(user.id), role: user.role }, config.auth.accessSecret, {
    expiresIn: config.auth.accessTtl,
    issuer: 'tradesignal-ai',
    audience: 'tradesignal-ai-client',
  });
}

export function verifyAccessToken(token) {
  try {
    const payload = jwt.verify(token, config.auth.accessSecret, {
      issuer: 'tradesignal-ai',
      audience: 'tradesignal-ai-client',
      algorithms: ['HS256'],
    });
    return { userId: Number(payload.sub), role: payload.role };
  } catch (err) {
    throw new AppError(401, err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN', 'Invalid or expired access token');
  }
}

export function refreshCookieOptions() {
  return {
    httpOnly: true,
    secure: config.auth.cookieSecure,
    sameSite: 'strict',
    path: '/api/auth',
    maxAge: config.auth.refreshTtlDays * 24 * 3600 * 1000,
  };
}

async function issueRefreshToken(conn, userId, meta) {
  const token = randomBytes(48).toString('base64url');
  const expiresAt = new Date(Date.now() + config.auth.refreshTtlDays * 24 * 3600 * 1000);
  const [res] = await conn.execute(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, user_agent, ip_address)
     VALUES (?, ?, ?, ?, ?)`,
    [userId, hashRefreshToken(token), expiresAt, meta.userAgent?.slice(0, 255) ?? null, meta.ip ?? null]
  );
  return { token, id: res.insertId };
}

export const publicUser = (u) => ({
  id: Number(u.id),
  email: u.email,
  displayName: u.display_name,
  role: u.role,
  baseCurrency: u.base_currency,
  createdAt: u.created_at,
  lastLoginAt: u.last_login_at ?? null,
});

/** Create user + funded USD paper wallet + opening ledger entry + default watchlist, atomically. */
export async function register({ email, password, displayName }, meta) {
  const passwordHash = await bcrypt.hash(password, config.auth.bcryptRounds);
  const startBalance = config.trading.startingBalanceUsd.toFixed(8);

  return withTransaction(async (conn) => {
    let userId;
    try {
      const [res] = await conn.execute(
        'INSERT INTO users (email, password_hash, display_name) VALUES (?, ?, ?)',
        [email, passwordHash, displayName]
      );
      userId = res.insertId;
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') throw conflict('An account with this email already exists');
      throw err;
    }

    const [w] = await conn.execute(
      "INSERT INTO wallets (user_id, currency, balance, reserved) VALUES (?, 'USD', ?, 0)",
      [userId, startBalance]
    );
    await conn.execute(
      `INSERT INTO wallet_transactions
         (wallet_id, user_id, tx_type, amount, balance_after, reserved_after, reference_type, note)
       VALUES (?, ?, 'DEPOSIT', ?, ?, 0, 'SIGNUP', 'Opening paper-trading balance')`,
      [w.insertId, userId, startBalance, startBalance]
    );
    await conn.execute(
      `INSERT INTO watchlist_items (user_id, asset_id, sort_order)
       SELECT ?, id, sort_order FROM assets WHERE symbol IN (?, ?, ?) AND is_active = 1`,
      [userId, ...DEFAULT_WATCHLIST]
    );

    const [[user]] = await conn.execute('SELECT * FROM users WHERE id = ?', [userId]);
    const refresh = await issueRefreshToken(conn, userId, meta);
    return { user, accessToken: signAccessToken(user), refreshToken: refresh.token };
  });
}

export async function login({ email, password }, meta) {
  const user = await queryOne('SELECT * FROM users WHERE email = ?', [email]);
  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  if (user.status !== 'ACTIVE') throw forbidden('This account is disabled');

  return withTransaction(async (conn) => {
    await conn.execute('UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE id = ?', [user.id]);
    const refresh = await issueRefreshToken(conn, user.id, meta);
    return { user, accessToken: signAccessToken(user), refreshToken: refresh.token };
  });
}

/** Rotate a refresh token. Returns a new access + refresh token pair. */
export async function refresh(presentedToken, meta) {
  if (!presentedToken) throw unauthorized('No refresh token');
  const tokenHash = hashRefreshToken(presentedToken);

  const outcome = await withTransaction(async (conn) => {
    const [[row]] = await conn.execute(
      `SELECT rt.*, u.status AS user_status, u.role, u.email, u.display_name, u.base_currency,
              u.created_at AS user_created_at, u.last_login_at
         FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id
        WHERE rt.token_hash = ? FOR UPDATE`,
      [tokenHash]
    );
    if (!row) return { error: 'INVALID' };

    if (row.revoked_at) {
      // Reuse of a rotated token: revoke the whole family for this user.
      await conn.execute(
        'UPDATE refresh_tokens SET revoked_at = UTC_TIMESTAMP() WHERE user_id = ? AND revoked_at IS NULL',
        [row.user_id]
      );
      return { error: 'REUSED' };
    }
    if (new Date(row.expires_at) <= new Date()) return { error: 'EXPIRED' };
    if (row.user_status !== 'ACTIVE') return { error: 'DISABLED' };

    const next = await issueRefreshToken(conn, row.user_id, meta);
    await conn.execute('UPDATE refresh_tokens SET revoked_at = UTC_TIMESTAMP(), replaced_by_id = ? WHERE id = ?', [
      next.id,
      row.id,
    ]);
    const user = {
      id: row.user_id,
      email: row.email,
      display_name: row.display_name,
      role: row.role,
      base_currency: row.base_currency,
      created_at: row.user_created_at,
      last_login_at: row.last_login_at,
    };
    return { user, accessToken: signAccessToken(user), refreshToken: next.token };
  });

  // Errors are thrown after commit so the reuse revocation is persisted.
  if (outcome.error === 'DISABLED') throw forbidden('This account is disabled');
  if (outcome.error === 'REUSED') throw new AppError(401, 'REFRESH_TOKEN_REUSED', 'Session invalidated, please log in again');
  if (outcome.error) throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Session expired, please log in again');
  return outcome;
}

export async function logout(presentedToken) {
  if (!presentedToken) return;
  await query('UPDATE refresh_tokens SET revoked_at = UTC_TIMESTAMP() WHERE token_hash = ? AND revoked_at IS NULL', [
    hashRefreshToken(presentedToken),
  ]);
}

/** The seeded demo login (left out of public deployments with SEED_DEMO_USER=false). */
export const DEMO_EMAIL = 'demo@tradesignal.local';

/** Whether the demo account exists and can sign in, so the login page only offers it then. */
export async function demoAvailable() {
  const row = await queryOne("SELECT 1 AS ok FROM users WHERE email = ? AND status = 'ACTIVE'", [DEMO_EMAIL]);
  return Boolean(row);
}

export async function getProfile(userId) {
  const user = await queryOne('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) throw unauthorized('Account no longer exists');
  const wallets = await query(
    `SELECT currency, balance, reserved, (balance - reserved) AS available, updated_at
       FROM wallets WHERE user_id = ? ORDER BY currency`,
    [userId]
  );
  return {
    user: publicUser(user),
    wallets: wallets.map((w) => ({
      currency: w.currency,
      balance: w.balance,
      reserved: w.reserved,
      available: w.available,
      updatedAt: w.updated_at,
    })),
  };
}
