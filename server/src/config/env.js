/**
 * Loads and validates environment variables once, at startup.
 * Anything misconfigured fails fast with a readable list of problems.
 */
import 'dotenv/config';
import { z } from 'zod';

// Process-wide: a missing field reads "Required" (in API error details and
// here) rather than zod's "expected string, received undefined".
z.config({
  customError: (iss) => (iss.code === 'invalid_type' && iss.input === undefined ? 'Required' : undefined),
});

const PLACEHOLDER_SECRET = /^replace-with/i;

const bool = z
  .enum(['true', 'false', '1', '0', 'yes', 'no'])
  .transform((v) => ['true', '1', 'yes'].includes(v));

const optionalKey = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : null));

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4100),
    CLIENT_ORIGIN: z.string().default('http://localhost:5173'),
    // Serve the built React app (client/dist) from this server when it exists.
    SERVE_CLIENT: bool.default(true),
    CLIENT_DIST_DIR: z.string().default(''),

    DB_HOST: z.string().min(1).default('127.0.0.1'),
    DB_PORT: z.coerce.number().int().default(3306),
    DB_USER: z.string().min(1),
    DB_PASSWORD: z.string().default(''),
    DB_NAME: z
      .string()
      .regex(/^[A-Za-z0-9_]+$/, 'DB_NAME may only contain letters, digits and underscores')
      .default('tradesignal'),
    DB_CONNECTION_LIMIT: z.coerce.number().int().min(1).max(100).default(10),
    DB_SSL: bool.default(false),
    DB_SSL_CA: z.string().optional(),
    DB_ALLOW_PUBLIC_KEY_RETRIEVAL: bool.default(false),
    // MySQL is only reachable over a private network (docker network, platform
    // private networking): allows key retrieval without TLS in production.
    DB_TRUSTED_NETWORK: bool.default(false),

    JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
    JWT_ACCESS_TTL: z.string().default('15m'),
    JWT_REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
    COOKIE_SECURE: bool.default(false),
    BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),

    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(300),
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(20),

    STARTING_BALANCE_USD: z.coerce.number().positive().default(100_000),
    TRADING_FEE_BPS: z.coerce.number().min(0).max(500).default(10),
    DEFAULT_FX_LEVERAGE: z.coerce.number().min(1).max(500).default(10),
    STOP_OUT_LEVEL_PCT: z.coerce.number().min(0).max(1000).default(50),
    MAX_QUOTE_AGE_MS: z.coerce.number().int().min(1000).max(600_000).default(15_000),

    MARKET_DATA_MODE: z.enum(['auto', 'simulator', 'live']).default('auto'),
    MARKET_TICK_MS: z.coerce.number().int().min(250).max(60_000).default(1000),
    BINANCE_BASE_URL: z.string().url().default('https://api.binance.com'),
    COINGECKO_API_KEY: optionalKey,
    TWELVEDATA_API_KEY: optionalKey,
    // Your Twelve Data plan's credit limits (free plan: 8/min, 800/day; 0 = no daily cap).
    // Polling is paced to stay inside them: 3 pairs on the free plan → every 6 minutes.
    TWELVEDATA_CREDITS_PER_MINUTE: z.coerce.number().int().min(1).default(8),
    TWELVEDATA_CREDITS_PER_DAY: z.coerce.number().int().min(0).default(800),
    ALPHAVANTAGE_API_KEY: optionalKey,
    EXCHANGERATE_API_KEY: optionalKey,

    AI_SIGNAL_ENGINE: z.enum(['rules', 'hybrid']).default('hybrid'),
    ANTHROPIC_API_KEY: optionalKey,
    LLM_MODEL: z.string().default('claude-opus-5-5'),
    LLM_EFFORT: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('low'),
    LLM_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(300_000).default(45_000),
    SIGNAL_TTL_MINUTES: z.coerce.number().int().min(5).max(43_200).default(10_080),
  })
  .superRefine((env, ctx) => {
    if (env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) {
      ctx.addIssue({ code: 'custom', path: ['JWT_REFRESH_SECRET'], message: 'must differ from JWT_ACCESS_SECRET' });
    }
    if (env.NODE_ENV === 'production') {
      for (const key of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) {
        if (PLACEHOLDER_SECRET.test(env[key])) {
          ctx.addIssue({ code: 'custom', path: [key], message: 'still set to the .env.example placeholder' });
        }
      }
      if (env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL && !env.DB_SSL && !env.DB_TRUSTED_NETWORK) {
        ctx.addIssue({
          code: 'custom',
          path: ['DB_ALLOW_PUBLIC_KEY_RETRIEVAL'],
          message: 'use DB_SSL=true in production (or DB_TRUSTED_NETWORK=true for a private-network MySQL)',
        });
      }
      if (!env.COOKIE_SECURE) {
        ctx.addIssue({ code: 'custom', path: ['COOKIE_SECURE'], message: 'must be true in production (HTTPS only)' });
      }
    }
  });

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const problems = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
  // eslint-disable-next-line no-console
  console.error(`\n[config] Invalid environment configuration:\n${problems}\n\nSee server/.env.example.\n`);
  process.exit(1);
}

const env = parsed.data;

export const config = Object.freeze({
  env: env.NODE_ENV,
  isProd: env.NODE_ENV === 'production',
  port: env.PORT,
  clientOrigins: env.CLIENT_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean),
  serveClient: env.SERVE_CLIENT,
  clientDistDir: env.CLIENT_DIST_DIR,

  db: {
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    connectionLimit: env.DB_CONNECTION_LIMIT,
    ssl: env.DB_SSL,
  },

  auth: {
    accessSecret: env.JWT_ACCESS_SECRET,
    refreshSecret: env.JWT_REFRESH_SECRET,
    accessTtl: env.JWT_ACCESS_TTL,
    refreshTtlDays: env.JWT_REFRESH_TTL_DAYS,
    cookieSecure: env.COOKIE_SECURE,
    bcryptRounds: env.BCRYPT_ROUNDS,
  },

  rateLimit: {
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    max: env.RATE_LIMIT_MAX,
    authMax: env.AUTH_RATE_LIMIT_MAX,
  },

  trading: {
    startingBalanceUsd: env.STARTING_BALANCE_USD,
    feeBps: env.TRADING_FEE_BPS,
    defaultFxLeverage: env.DEFAULT_FX_LEVERAGE,
    stopOutLevelPct: env.STOP_OUT_LEVEL_PCT,
    maxQuoteAgeMs: env.MAX_QUOTE_AGE_MS,
  },

  market: {
    mode: env.MARKET_DATA_MODE,
    tickMs: env.MARKET_TICK_MS,
    binanceBaseUrl: env.BINANCE_BASE_URL,
    coingeckoKey: env.COINGECKO_API_KEY,
    twelveDataKey: env.TWELVEDATA_API_KEY,
    twelveDataCredits: { perMinute: env.TWELVEDATA_CREDITS_PER_MINUTE, perDay: env.TWELVEDATA_CREDITS_PER_DAY },
    alphaVantageKey: env.ALPHAVANTAGE_API_KEY,
    exchangeRateKey: env.EXCHANGERATE_API_KEY,
  },

  signals: {
    engine: env.AI_SIGNAL_ENGINE,
    anthropicKey: env.ANTHROPIC_API_KEY,
    llmModel: env.LLM_MODEL,
    llmEffort: env.LLM_EFFORT,
    llmTimeoutMs: env.LLM_TIMEOUT_MS,
    ttlMinutes: env.SIGNAL_TTL_MINUTES,
  },
});
