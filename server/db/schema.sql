-- ════════════════════════════════════════════════════════════════════
-- TradeSignal AI – MySQL schema (requires MySQL 8.0.19+)
--
-- Idempotent: every table uses CREATE TABLE IF NOT EXISTS, so running this
-- file twice is safe. Use `npm run db:reset` (scripts/db-init.js --reset)
-- to drop and rebuild in development.
--
-- Conventions
--   * All timestamps are stored in UTC (the app sets time_zone = '+00:00').
--   * Money / prices / quantities are DECIMAL, never FLOAT.
--       prices      DECIMAL(24,10)  (covers BTC ~1e5 and EUR/USD to 5 dp)
--       quantities  DECIMAL(28,10)
--       money (USD) DECIMAL(24,8)
-- ════════════════════════════════════════════════════════════════════

SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- ────────────────────────────────────────────────────────────────────
-- users
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id              BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  email           VARCHAR(255)     NOT NULL,
  password_hash   VARCHAR(100)     NOT NULL,
  display_name    VARCHAR(80)      NOT NULL,
  role            ENUM('USER','ADMIN')        NOT NULL DEFAULT 'USER',
  status          ENUM('ACTIVE','DISABLED')   NOT NULL DEFAULT 'ACTIVE',
  base_currency   CHAR(3)          NOT NULL DEFAULT 'USD',
  last_login_at   DATETIME         NULL,
  created_at      DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Refresh tokens are stored hashed (SHA-256) so a DB leak does not leak sessions.
-- Rotation: each refresh revokes the old row and links it to its replacement.
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id              BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  user_id         BIGINT UNSIGNED  NOT NULL,
  token_hash      CHAR(64)         NOT NULL,
  expires_at      DATETIME         NOT NULL,
  revoked_at      DATETIME         NULL,
  replaced_by_id  BIGINT UNSIGNED  NULL,
  user_agent      VARCHAR(255)     NULL,
  ip_address      VARCHAR(45)      NULL,
  created_at      DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_refresh_token_hash (token_hash),
  KEY ix_refresh_user (user_id, revoked_at),
  CONSTRAINT fk_refresh_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_refresh_replaced FOREIGN KEY (replaced_by_id) REFERENCES refresh_tokens (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ────────────────────────────────────────────────────────────────────
-- assets – tradable pairs
--   price_precision : decimals shown/accepted for prices (BTC 2, EUR/USD 5, USD/JPY 3)
--   pip_size        : forex pip (0.0001, or 0.01 for JPY pairs); crypto = tick size
--   tick_size       : smallest price increment
--   qty_step        : smallest order-size increment (crypto: coins, forex: units)
--   contract_size   : units per 1 "lot" for display (forex 100,000; crypto 1)
--   max_leverage    : 1 = spot / fully funded (crypto); >1 = margin (forex)
--   default_spread  : typical bid/ask spread in price units (used by the simulator)
--   sim_volatility  : annualised volatility used by the market simulator
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS assets (
  id               INT UNSIGNED     NOT NULL AUTO_INCREMENT,
  symbol           VARCHAR(20)      NOT NULL,
  asset_type       ENUM('CRYPTO','FOREX') NOT NULL,
  base_currency    VARCHAR(10)      NOT NULL,
  quote_currency   VARCHAR(10)      NOT NULL,
  display_name     VARCHAR(60)      NOT NULL,
  price_precision  TINYINT UNSIGNED NOT NULL,
  qty_precision    TINYINT UNSIGNED NOT NULL,
  pip_size         DECIMAL(20,10)   NOT NULL,
  tick_size        DECIMAL(20,10)   NOT NULL,
  qty_step         DECIMAL(20,10)   NOT NULL,
  min_qty          DECIMAL(28,10)   NOT NULL,
  max_qty          DECIMAL(28,10)   NOT NULL,
  contract_size    DECIMAL(20,4)    NOT NULL DEFAULT 1,
  max_leverage     DECIMAL(6,2)     NOT NULL DEFAULT 1,
  default_spread   DECIMAL(20,10)   NOT NULL,
  sim_volatility   DECIMAL(8,5)     NOT NULL,
  -- Provider symbol mapping for live data (NULL = simulator only)
  binance_symbol   VARCHAR(20)      NULL,   -- e.g. BTCUSDT
  coingecko_id     VARCHAR(60)      NULL,   -- e.g. bitcoin
  fx_symbol        VARCHAR(20)      NULL,   -- e.g. EUR/USD for TwelveData
  is_active        TINYINT(1)       NOT NULL DEFAULT 1,
  sort_order       SMALLINT         NOT NULL DEFAULT 0,
  created_at       DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_assets_symbol (symbol),
  KEY ix_assets_type_active (asset_type, is_active, sort_order),
  CONSTRAINT ck_assets_precision CHECK (price_precision <= 10 AND qty_precision <= 10),
  CONSTRAINT ck_assets_positive  CHECK (pip_size > 0 AND tick_size > 0 AND qty_step > 0
                                        AND min_qty > 0 AND max_qty >= min_qty
                                        AND max_leverage >= 1 AND default_spread >= 0
                                        AND sim_volatility > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ────────────────────────────────────────────────────────────────────
-- market_candles – OHLCV history. Composite PK doubles as the range index
-- used by "latest N candles for asset/timeframe" queries.
-- open_time is the UTC start of the bar.
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS market_candles (
  asset_id     INT UNSIGNED   NOT NULL,
  timeframe    ENUM('1m','5m','1h','1D') NOT NULL,
  open_time    DATETIME       NOT NULL,
  open         DECIMAL(24,10) NOT NULL,
  high         DECIMAL(24,10) NOT NULL,
  low          DECIMAL(24,10) NOT NULL,
  close        DECIMAL(24,10) NOT NULL,
  volume       DECIMAL(28,8)  NOT NULL DEFAULT 0,
  source       ENUM('SEED','SIMULATOR','BINANCE','COINGECKO','TWELVEDATA','ALPHAVANTAGE','EXCHANGERATE')
                              NOT NULL DEFAULT 'SIMULATOR',
  updated_at   DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (asset_id, timeframe, open_time),
  CONSTRAINT fk_candles_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE,
  CONSTRAINT ck_candles_ohlc CHECK (
      low > 0 AND high >= low
      AND open  BETWEEN low AND high
      AND close BETWEEN low AND high
      AND volume >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ────────────────────────────────────────────────────────────────────
-- watchlist_items – per-user pinned assets
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS watchlist_items (
  user_id     BIGINT UNSIGNED NOT NULL,
  asset_id    INT UNSIGNED    NOT NULL,
  sort_order  SMALLINT        NOT NULL DEFAULT 0,
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, asset_id),
  KEY ix_watchlist_asset (asset_id),
  CONSTRAINT fk_watchlist_user  FOREIGN KEY (user_id)  REFERENCES users (id)  ON DELETE CASCADE,
  CONSTRAINT fk_watchlist_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ────────────────────────────────────────────────────────────────────
-- wallets – one row per user per currency (paper money).
--   balance  : total cash in the wallet
--   reserved : cash locked by open LIMIT orders and margin on open positions
--   available = balance - reserved   (enforced >= 0 by the CHECK)
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS wallets (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     BIGINT UNSIGNED NOT NULL,
  currency    VARCHAR(10)     NOT NULL,
  balance     DECIMAL(24,8)   NOT NULL DEFAULT 0,
  reserved    DECIMAL(24,8)   NOT NULL DEFAULT 0,
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_wallet_user_currency (user_id, currency),
  CONSTRAINT fk_wallet_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  -- reserved may exceed balance: with leveraged positions a realised loss can
  -- leave less cash than the margin still held by other positions (margin
  -- level < 100%). New exposure is only allowed while free margin >= 0.
  CONSTRAINT ck_wallet_amounts CHECK (balance >= 0 AND reserved >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Append-only ledger: every balance change writes one row (audit trail).
CREATE TABLE IF NOT EXISTS wallet_transactions (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  wallet_id       BIGINT UNSIGNED NOT NULL,
  user_id         BIGINT UNSIGNED NOT NULL,
  tx_type         ENUM('DEPOSIT','WITHDRAWAL','TRADE_DEBIT','TRADE_CREDIT','FEE',
                       'REALIZED_PNL','RESERVE','RELEASE','ADJUSTMENT') NOT NULL,
  amount          DECIMAL(24,8)   NOT NULL,       -- signed change to balance (or reserved for RESERVE/RELEASE)
  balance_after   DECIMAL(24,8)   NOT NULL,
  reserved_after  DECIMAL(24,8)   NOT NULL,
  reference_type  ENUM('ORDER','TRADE','POSITION','SEED','ADMIN','SIGNUP') NULL,
  reference_id    BIGINT UNSIGNED NULL,
  note            VARCHAR(255)    NULL,
  created_at      DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_wtx_wallet_time (wallet_id, created_at),
  KEY ix_wtx_user_time (user_id, created_at),
  KEY ix_wtx_reference (reference_type, reference_id),
  CONSTRAINT fk_wtx_wallet FOREIGN KEY (wallet_id) REFERENCES wallets (id) ON DELETE CASCADE,
  CONSTRAINT fk_wtx_user   FOREIGN KEY (user_id)   REFERENCES users (id)   ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ────────────────────────────────────────────────────────────────────
-- ai_signals – output of the signal engine (created before orders so
-- orders can reference the signal that prefilled them).
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS ai_signals (
  id               BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  asset_id         INT UNSIGNED     NOT NULL,
  requested_by     BIGINT UNSIGNED  NULL,          -- NULL = generated by the system scheduler
  timeframe        ENUM('1m','5m','1h','1D') NOT NULL,
  direction        ENUM('BUY','SELL','HOLD') NOT NULL,
  confidence       TINYINT UNSIGNED NOT NULL,      -- 0..100
  price_at_signal  DECIMAL(24,10)   NOT NULL,
  entry_low        DECIMAL(24,10)   NULL,
  entry_high       DECIMAL(24,10)   NULL,
  stop_loss        DECIMAL(24,10)   NULL,
  take_profit_1    DECIMAL(24,10)   NULL,
  take_profit_2    DECIMAL(24,10)   NULL,
  risk_reward      DECIMAL(8,2)     NULL,
  score            DECIMAL(6,3)     NOT NULL,      -- raw weighted score, -1..+1
  indicators       JSON             NOT NULL,      -- {rsi14, macd:{...}, ema:{...}, atr14, volumeZ, ...}
  rationale        TEXT             NOT NULL,
  engine           ENUM('RULES','LLM','HYBRID') NOT NULL DEFAULT 'RULES',
  model            VARCHAR(80)      NULL,          -- LLM model id when engine <> RULES
  candles_used     SMALLINT UNSIGNED NOT NULL,
  status           ENUM('ACTIVE','EXPIRED','HIT_TP','HIT_SL','INVALIDATED') NOT NULL DEFAULT 'ACTIVE',
  expires_at       DATETIME         NOT NULL,
  created_at       DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY ix_signals_asset_tf_time (asset_id, timeframe, created_at),
  KEY ix_signals_time (created_at),
  KEY ix_signals_status_exp (status, expires_at),
  KEY ix_signals_user (requested_by, created_at),
  CONSTRAINT fk_signals_asset FOREIGN KEY (asset_id)     REFERENCES assets (id) ON DELETE CASCADE,
  CONSTRAINT fk_signals_user  FOREIGN KEY (requested_by) REFERENCES users (id)  ON DELETE SET NULL,
  CONSTRAINT ck_signals_confidence CHECK (confidence <= 100),
  CONSTRAINT ck_signals_score CHECK (score BETWEEN -1 AND 1),
  CONSTRAINT ck_signals_entry CHECK (entry_low IS NULL OR entry_high IS NULL OR entry_low <= entry_high)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ────────────────────────────────────────────────────────────────────
-- positions – net position per user per asset.
-- Only ONE open position per (user, asset): enforced with a generated
-- column that is 1 while OPEN and NULL once CLOSED (NULLs don't collide
-- in a UNIQUE index, so closed history rows are unlimited).
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS positions (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id          BIGINT UNSIGNED NOT NULL,
  asset_id         INT UNSIGNED    NOT NULL,
  side             ENUM('LONG','SHORT') NOT NULL,
  quantity         DECIMAL(28,10)  NOT NULL,
  avg_entry_price  DECIMAL(24,10)  NOT NULL,
  leverage         DECIMAL(6,2)    NOT NULL DEFAULT 1,
  margin_used      DECIMAL(24,8)   NOT NULL DEFAULT 0,  -- cash locked in wallets.reserved
  stop_loss        DECIMAL(24,10)  NULL,
  take_profit      DECIMAL(24,10)  NULL,
  realized_pnl     DECIMAL(24,8)   NOT NULL DEFAULT 0,  -- accumulated over partial closes
  fees_paid        DECIMAL(24,8)   NOT NULL DEFAULT 0,
  status           ENUM('OPEN','CLOSED') NOT NULL DEFAULT 'OPEN',
  open_flag        TINYINT GENERATED ALWAYS AS (IF(status = 'OPEN', 1, NULL)) STORED,
  opened_at        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_at        DATETIME        NULL,
  updated_at       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_positions_one_open (user_id, asset_id, open_flag),
  KEY ix_positions_user_status (user_id, status, opened_at),
  KEY ix_positions_asset_status (asset_id, status),
  CONSTRAINT fk_positions_user  FOREIGN KEY (user_id)  REFERENCES users (id)  ON DELETE CASCADE,
  CONSTRAINT fk_positions_asset FOREIGN KEY (asset_id) REFERENCES assets (id),
  CONSTRAINT ck_positions_amounts CHECK (quantity >= 0 AND avg_entry_price > 0
                                         AND leverage >= 1 AND margin_used >= 0 AND fees_paid >= 0),
  CONSTRAINT ck_positions_closed CHECK ((status = 'OPEN' AND closed_at IS NULL)
                                     OR (status = 'CLOSED' AND closed_at IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ────────────────────────────────────────────────────────────────────
-- orders
--   reserved_amount : cash locked while a LIMIT order is OPEN (released on fill/cancel)
--   client_order_id : optional idempotency key from the client (unique per user)
--   source          : USER, or an automatic close triggered by SL / TP
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS orders (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id          BIGINT UNSIGNED NOT NULL,
  asset_id         INT UNSIGNED    NOT NULL,
  client_order_id  VARCHAR(64)     NULL,
  side             ENUM('BUY','SELL') NOT NULL,
  order_type       ENUM('MARKET','LIMIT') NOT NULL,
  time_in_force    ENUM('GTC','IOC') NOT NULL DEFAULT 'GTC',
  quantity         DECIMAL(28,10)  NOT NULL,
  limit_price      DECIMAL(24,10)  NULL,
  stop_loss        DECIMAL(24,10)  NULL,
  take_profit      DECIMAL(24,10)  NULL,
  leverage         DECIMAL(6,2)    NOT NULL DEFAULT 1,
  status           ENUM('PENDING','OPEN','FILLED','CANCELLED','REJECTED','EXPIRED') NOT NULL DEFAULT 'PENDING',
  filled_quantity  DECIMAL(28,10)  NOT NULL DEFAULT 0,
  avg_fill_price   DECIMAL(24,10)  NULL,
  reserved_amount  DECIMAL(24,8)   NOT NULL DEFAULT 0,
  source           ENUM('USER','STOP_LOSS','TAKE_PROFIT','SYSTEM') NOT NULL DEFAULT 'USER',
  signal_id        BIGINT UNSIGNED NULL,
  position_id      BIGINT UNSIGNED NULL,
  reject_reason    VARCHAR(255)    NULL,
  created_at       DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at       DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  filled_at        DATETIME(3)     NULL,
  cancelled_at     DATETIME(3)     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_orders_client_id (user_id, client_order_id),
  KEY ix_orders_user_time (user_id, created_at),
  KEY ix_orders_user_status (user_id, status),
  KEY ix_orders_matching (asset_id, status, order_type, side, limit_price),
  KEY ix_orders_signal (signal_id),
  KEY ix_orders_position (position_id),
  CONSTRAINT fk_orders_user     FOREIGN KEY (user_id)     REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_orders_asset    FOREIGN KEY (asset_id)    REFERENCES assets (id),
  CONSTRAINT fk_orders_signal   FOREIGN KEY (signal_id)   REFERENCES ai_signals (id) ON DELETE SET NULL,
  CONSTRAINT fk_orders_position FOREIGN KEY (position_id) REFERENCES positions (id) ON DELETE SET NULL,
  CONSTRAINT ck_orders_qty   CHECK (quantity > 0 AND filled_quantity >= 0 AND filled_quantity <= quantity),
  CONSTRAINT ck_orders_limit CHECK ((order_type = 'LIMIT'  AND limit_price IS NOT NULL AND limit_price > 0)
                                 OR (order_type = 'MARKET' AND limit_price IS NULL)),
  CONSTRAINT ck_orders_misc  CHECK (leverage >= 1 AND reserved_amount >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ────────────────────────────────────────────────────────────────────
-- trades – individual fills (an order produces one or more trades)
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS trades (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id      BIGINT UNSIGNED NOT NULL,
  user_id       BIGINT UNSIGNED NOT NULL,
  asset_id      INT UNSIGNED    NOT NULL,
  position_id   BIGINT UNSIGNED NULL,
  side          ENUM('BUY','SELL') NOT NULL,
  quantity      DECIMAL(28,10)  NOT NULL,
  price         DECIMAL(24,10)  NOT NULL,
  notional      DECIMAL(24,8)   NOT NULL,         -- quantity * price, in quote currency
  fee           DECIMAL(24,8)   NOT NULL DEFAULT 0,
  fee_currency  VARCHAR(10)     NOT NULL DEFAULT 'USD',
  realized_pnl  DECIMAL(24,8)   NOT NULL DEFAULT 0,  -- non-zero when the fill reduces a position
  executed_at   DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_trades_user_time (user_id, executed_at),
  KEY ix_trades_order (order_id),
  KEY ix_trades_asset_time (asset_id, executed_at),
  KEY ix_trades_position (position_id),
  CONSTRAINT fk_trades_order    FOREIGN KEY (order_id)    REFERENCES orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_trades_user     FOREIGN KEY (user_id)     REFERENCES users (id)  ON DELETE CASCADE,
  CONSTRAINT fk_trades_asset    FOREIGN KEY (asset_id)    REFERENCES assets (id),
  CONSTRAINT fk_trades_position FOREIGN KEY (position_id) REFERENCES positions (id) ON DELETE SET NULL,
  CONSTRAINT ck_trades_amounts CHECK (quantity > 0 AND price > 0 AND notional >= 0 AND fee >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
