# TradeSignal AI – Crypto & Forex Paper-Trading Platform

A full-stack trading terminal for **crypto** (`BTC/USD`, `ETH/USD`, `SOL/USD`) and **forex** (`EUR/USD`, `GBP/USD`, `USD/JPY`) with a built-in **AI trading-signal engine**. You trade with a **simulated (paper) balance**. Market data comes from public APIs when they are configured and reachable, and from a built-in market simulator when they are not.

> **Disclaimer.** TradeSignal AI is for education and analysis only. Its AI signals, indicators and simulated trade executions are **not financial advice** and are not a recommendation to buy or sell anything. The sample market data is generated, not real history. Trading real crypto and forex carries a high risk of loss.

| Layer | Stack |
|---|---|
| Client | React 19 (Vite), React Router, Tailwind CSS 4, `lightweight-charts` (price chart), Recharts (portfolio charts), Lucide icons, Axios + WebSocket |
| API | Node.js 20+, Express, `mysql2/promise`, JWT (access token + rotating HTTP-only refresh cookie), `bcryptjs`, `zod`, `helmet`, `express-rate-limit`, `ws` |
| Database | MySQL **8.0.19+** (InnoDB, foreign keys, CHECK constraints) |

---

## Build status

| Phase | Scope | Status |
|---|---|---|
| 1 | Project setup, `.env.example`, MySQL schema + seed, DB runner, DB pool + health check | ✅ done |
| 2 | Auth routes, market-data service (simulator + live fetchers), WebSocket feed, AI signal engine + routes | ✅ done |
| 3 | Order execution engine (transactional), risk engine (limit fills, SL/TP, stop-out), portfolio and history endpoints | ✅ done |
| 4 | React trading terminal, live chart, signal panel, order ticket, portfolio / history / signals views | ✅ done |
| 5 | End-to-end wiring check (API + browser e2e suites), single-origin production serving, root scripts, run guide | ✅ done |

**Putting it online:** see [DEPLOY.md](DEPLOY.md) (Railway, or your own server with Docker Compose and automatic HTTPS).

---

## Quick start

You need Node.js 20+ and MySQL 8.0.19+ (steps 1–3 below explain the details).

```bash
git clone https://github.com/electron1966/Electron-app.git && cd Electron-app
npm run install:all                     # npm ci in server/ and client/
cp server/.env.example server/.env      # then set DB_* and the two JWT secrets
npm run db:init                         # schema + seed (safe to re-run)
npm run dev                             # API on :4100 and the client on :5173, together
```

Open http://localhost:5173 and click **Use the demo account** (`demo@tradesignal.local` / `Demo@12345`).

| Root script | Does |
|---|---|
| `npm run install:all` | `npm ci` in `server/` and `client/` |
| `npm run db:init` / `npm run db:reset` | create + seed the database / drop this app's tables and re-seed (asks first) |
| `npm run dev` | API (`node --watch`) and Vite together, output prefixed `[api]` / `[web]`. Ctrl+C stops both |
| `npm run build` | build the client into `client/dist/` |
| `npm start` | start the API; once the client is built it also serves it, so the whole app is on http://localhost:4100 |
| `npm test` / `npm run lint` | server + client unit tests / client ESLint |
| `npm run test:e2e` / `npm run test:ui` | end-to-end suites against a running server (see [Running the tests](#running-the-tests)) |

The numbered steps below do the same thing one piece at a time.

---

## Project layout

```
Electron-app/
├── README.md
├── package.json                # root convenience scripts (install:all, dev, build, start, test, …)
├── scripts/dev.mjs             # runs the API and the Vite dev server together
├── client/                     # React trading terminal (see "The client" below)
│   └── e2e/ui.e2e.mjs          # browser end-to-end test (Playwright)
└── server/
    ├── .env.example            # every setting, documented
    ├── package.json
    ├── db/
    │   ├── schema.sql          # tables, keys, indexes, CHECK constraints (idempotent)
    │   └── seed.sql            # GENERATED: assets, demo user/wallet/watchlist, 7,590 sample candles
    ├── scripts/
    │   ├── db-init.js          # safe runner: create DB → schema → seed (and guarded --reset)
    │   └── generate-seed.js    # regenerates seed.sql deterministically
    ├── test/                   # signals, positionMath (P&L / margin), validation (order rules)
    │   └── e2e/api.e2e.js      # API end-to-end test against a running server
    └── src/
        ├── index.js            # HTTP + WebSocket server, market start-up, graceful shutdown
        ├── app.js              # Express app: security middleware, routes, error handling
        ├── staticClient.js     # serves client/dist (SPA fallback, cache headers) when it is built
        ├── config/env.js       # zod-validated environment (fails fast with a clear list)
        ├── db/                 # mysql2 pool, query helpers, withTransaction(), connection options
        ├── middleware/         # auth (JWT), validate (zod), security, JSON error handler
        ├── routes/             # health, auth, market, signals, orders, portfolio
        ├── services/
        │   ├── authService.js  # bcrypt, JWT access tokens, rotating refresh tokens
        │   ├── market/         # marketService, candleBook, simulator, providers/ (Binance, CoinGecko, FX)
        │   ├── signals/        # indicators, scoring (rules), llmReview, merge (guardrails), signalService
        │   └── trading/        # executionEngine, riskEngine, portfolioService, positionMath, validation, fx, events
        ├── ws/marketSocket.js  # /ws live quotes, candle subscriptions, per-user account events
        └── utils/              # errors, number helpers
```

---

## Prerequisites

- **Node.js 20+** and npm
- **MySQL 8.0.19 or later** (MariaDB is not supported: the schema uses MySQL 8 CHECK constraints, generated columns and `INSERT … AS alias` syntax)

## 1. Create the MySQL database and user

As a MySQL admin (for example `mysql -u root -p`):

```sql
CREATE DATABASE tradesignal CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'tradesignal'@'localhost' IDENTIFIED BY 'choose-a-strong-password';
GRANT ALL PRIVILEGES ON tradesignal.* TO 'tradesignal'@'localhost';
```

The runner creates the database itself if the user is allowed to, so the `CREATE DATABASE` line is optional when the user has that privilege.

Or with Docker:

```bash
docker run -d --name tradesignal-mysql -p 3306:3306 \
  -e MYSQL_ROOT_PASSWORD=rootpass -e MYSQL_DATABASE=tradesignal \
  -e MYSQL_USER=tradesignal -e MYSQL_PASSWORD=choose-a-strong-password \
  mysql:8.4
```

## 2. Configure the server

```bash
cd server
cp .env.example .env
npm install
```

Edit `.env`. At minimum, set:

| Variable | What to put |
|---|---|
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | your MySQL connection |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | two **different** random strings, 32+ chars: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` / `DB_SSL` | see "MySQL 8 authentication" below |

All other variables have working defaults. See [Environment variables](#environment-variables).

### MySQL 8 authentication

MySQL 8 users use `caching_sha2_password` by default. Over a plain (non-TLS) connection the driver then needs the server's RSA key, and refuses with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` unless you choose one of these:

- **Local/dev MySQL** (localhost or a Docker network): `DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true` (this is the default in `.env.example`).
- **Remote or production MySQL**: `DB_SSL=true`, plus `DB_SSL_CA=/path/to/ca.pem` if the server uses a private CA. Key retrieval without TLS is refused when `NODE_ENV=production`, unless `DB_TRUSTED_NETWORK=true` says MySQL is only reachable over a private network (the Docker Compose and Railway setups in [DEPLOY.md](DEPLOY.md)).

## 3. Initialise the database

```bash
npm run db:init
```

This creates the database if needed, applies `db/schema.sql`, then `db/seed.sql`:

```
→ MySQL tradesignal@127.0.0.1:3306, database "tradesignal"
✔ applied schema.sql
✔ applied seed.sql
Database ready: 6 assets, 7590 candles, 1 users, 1 wallets.
Demo login: demo@tradesignal.local / Demo@12345
```

| Command | Effect |
|---|---|
| `npm run db:init` | create DB if missing, schema, seed. **Safe to re-run**: nothing is overwritten |
| `npm run db:init -- --schema-only` | schema only |
| `npm run db:seed` | seed only (tables must exist) |
| `npm run db:reset` | **drops this app's 11 tables** (only those, never the whole database), then schema + seed. Asks you to type the database name; `-- --yes` skips the prompt. Refused when `NODE_ENV=production` unless `ALLOW_DB_RESET=true` |
| `npm run seed:generate` | rebuild `db/seed.sql` from `scripts/generate-seed.js` |

You can also apply the files by hand: `mysql -u tradesignal -p tradesignal < db/schema.sql`, then the same for `db/seed.sql`.

## 4. Run the API

```bash
npm run dev      # auto-restarts on file changes
# or
npm start
```

Check it:

```bash
curl http://localhost:4100/api/health
```

```json
{
  "status": "ok",
  "checks": {
    "database": { "ok": true, "latencyMs": 1.4, "version": "8.0.46", "name": "tradesignal" },
    "schema":   { "ok": true, "missing": [] },
    "seed":     { "ok": true, "assets": 6, "candles": 7590, "users": 1 }
  }
}
```

`/api/health` returns **503** with `"status": "degraded"` when MySQL is unreachable or tables are missing. `/api/health/live` only says the process is up (for container liveness probes).

## 5. Run the client

In a second terminal:

```bash
cd client
npm install
npm run dev        # http://localhost:5173
```

Open http://localhost:5173 and click **Use the demo account** (or register: new accounts start with $100,000 of paper money).

From the repository root, `npm run dev` starts the API and the client together instead of two terminals.

In development Vite proxies `/api` and `/ws` to `http://localhost:4100`, so the browser sees a single origin and the `SameSite=Strict` refresh cookie works. If the API runs elsewhere, set `VITE_API_PROXY` in `client/.env` (see `client/.env.example`).

## 6. Run it in production (one origin)

The API serves the built client itself, so one Node process on one port is the whole app:

```bash
npm run build                    # → client/dist/
cd server && NODE_ENV=production npm start
```

The server log says `[web] serving the client from …/client/dist`. Then:

- `/api/*` is the API and `/ws` the WebSocket. Any other `GET` path returns `index.html`, so deep links like `/portfolio` work on reload. An unknown `/api/…` path is still a JSON 404.
- `/assets/*` (hashed file names) is cached for a year as `immutable`; `index.html` is sent `no-cache`, so a new deploy is picked up on the next load.
- Pages get a strict Content-Security-Policy (`'self'` only, `frame-ancestors 'none'`).
- The WebSocket accepts the page's own origin plus anything in `CLIENT_ORIGIN`, and refuses others.

For production, also set:

| Setting | Why |
|---|---|
| `NODE_ENV=production` | stricter startup checks; refuses placeholder secrets |
| `COOKIE_SECURE=true` and HTTPS in front | the refresh cookie is only sent over HTTPS |
| `DB_SSL=true` (and `DB_SSL_CA`) for a remote MySQL | key retrieval without TLS is refused in production |
| `CLIENT_ORIGIN=https://your.domain` | CORS and WebSocket allow-list (same-origin pages work without it) |

Put a TLS-terminating proxy (nginx, Caddy, a load balancer) in front of the one port. It must forward WebSocket upgrades on `/ws` and set `X-Forwarded-For`. Example for nginx:

```nginx
location / {
  proxy_pass http://127.0.0.1:4100;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}
```

To serve the client from somewhere else (a CDN or another host), set `SERVE_CLIENT=false` on the API. At build time set `VITE_API_URL` / `VITE_WS_URL`, add the client's origin to `CLIENT_ORIGIN`, and use HTTPS on both. `CLIENT_DIST_DIR` points the API at a build in another folder.

---

## Database design

```
users ─┬─< refresh_tokens
       ├─< wallets ─< wallet_transactions      (append-only ledger)
       ├─< watchlist_items >─ assets
       ├─< orders ──< trades
       │     ├──> ai_signals  (signal that prefilled the ticket, optional)
       │     └──> positions
       └─< positions >─ assets
assets ─┬─< market_candles     (PK: asset_id, timeframe, open_time)
        └─< ai_signals
```

| Table | Purpose and key rules |
|---|---|
| `users` | email (unique), bcrypt hash, role, status |
| `refresh_tokens` | SHA-256 **hashes** of refresh tokens, with expiry, revocation and a rotation chain |
| `assets` | `asset_type` `CRYPTO`/`FOREX`, base/quote currency, `price_precision`, `pip_size`, `tick_size`, `qty_step`, min/max size, `contract_size` (100,000 for FX lots), `max_leverage` (crypto 1× spot, FX 30×), typical spread, simulator volatility, and provider symbols (Binance, CoinGecko, FX) |
| `market_candles` | OHLCV per asset per timeframe (`1m`, `5m`, `1h`, `1D`), UTC. A CHECK keeps `low ≤ open, close ≤ high`. `source` records where each bar came from |
| `wallets` | one per user per currency. `balance` (cash) and `reserved` (margin held by positions + cash held by OPEN limit orders). CHECK: both ≥ 0. `reserved` may exceed `balance` after a leveraged loss (that is a margin level below 100%); new exposure then needs free margin ≥ 0 |
| `wallet_transactions` | every balance change, with `balance_after` and a reference to the order, trade or position that caused it |
| `orders` | `MARKET`/`LIMIT`, `BUY`/`SELL`, optional SL/TP, leverage, status lifecycle, idempotency key `(user_id, client_order_id)`. CHECK: a LIMIT order needs a price, a MARKET order has none |
| `trades` | the fills: price, quantity, notional, fee, realized P&L |
| `positions` | net position (`LONG`/`SHORT`) per user per asset: average entry, margin used, SL/TP, realized P&L. **At most one OPEN position per user and asset** (enforced by a unique index on a generated column). Closed rows are kept as history |
| `ai_signals` | direction `BUY`/`SELL`/`HOLD`, confidence 0–100 (CHECK), entry zone, SL, TP1/TP2, risk:reward, raw score, indicator readings (JSON), rationale, engine/model, status, expiry |

All money, price and quantity columns are `DECIMAL`, and mysql2 returns them as strings so no precision is lost. Every connection runs in UTC.

### Seed data

- **6 assets** with realistic precision (BTC 2 dp, EUR/USD 5 dp, USD/JPY 3 dp), pip sizes and spreads.
- **Demo user** `demo@tradesignal.local` / `Demo@12345`, a **$100,000** USD paper wallet (with its ledger entry) and a 4-asset watchlist. Left out with `SEED_DEMO_USER=false`.
- **7,590 sample candles**: 300 bars each of `1m`, `5m` and `1h`, and 365 bars of `1D`, for every asset. They come from a seeded random walk with each asset's volatility, alternating trend regimes, volatility clustering and volume that rises on big moves, so the RSI, MACD and EMA indicators have real patterns to react to. **This is sample data, not real market history.** Timestamps are worked out from `NOW()` when you seed, so the newest bar is always the current one.

Re-seeding never resets balances or overwrites candles that already exist.

---

## Environment variables

All live in `server/.env` and are validated at startup. A bad value stops the server with a list of what is wrong.

| Variable | Default | Notes |
|---|---|---|
| `NODE_ENV` | `development` | `production` turns on stricter checks (real secrets, `COOKIE_SECURE`, TLS to the DB) |
| `PORT` | `4100` | API port |
| `CLIENT_ORIGIN` | `http://localhost:5173` | CORS and WebSocket origin allow-list, comma-separated (the API's own origin is always allowed) |
| `SERVE_CLIENT` | `true` | serve the built client (`client/dist`) from the API when it exists |
| `CLIENT_DIST_DIR` | – | serve the client from this folder instead of `../client/dist` |
| `DB_HOST` `DB_PORT` `DB_USER` `DB_PASSWORD` `DB_NAME` | `127.0.0.1` `3306` – – `tradesignal` | MySQL connection |
| `DB_CONNECTION_LIMIT` | `10` | pool size |
| `DB_SSL` / `DB_SSL_CA` | `false` / – | TLS to MySQL |
| `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` | `false` (`true` in the example) | local MySQL 8 only, see above |
| `DB_TRUSTED_NETWORK` | `false` | production: allow key retrieval without TLS because MySQL is only on a private network |
| `SEED_DEMO_USER` | `true` | `false` leaves the demo login out of the seed; the login page then hides "Use the demo account" |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | – | **required**, 32+ chars, must differ |
| `JWT_ACCESS_TTL` / `JWT_REFRESH_TTL_DAYS` | `15m` / `7` | token lifetimes |
| `COOKIE_SECURE` | `false` | must be `true` in production (HTTPS) |
| `BCRYPT_ROUNDS` | `12` | password-hash cost, 10–15 |
| `RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX` | `60000` / `300` | general API limit per IP |
| `AUTH_RATE_LIMIT_MAX` | `20` | failed login/register attempts per 15 minutes per IP (successful ones are not counted). Session refresh has its own limit of 10× this |
| `STARTING_BALANCE_USD` | `100000` | paper balance for new sign-ups |
| `TRADING_FEE_BPS` | `10` | simulated fee per fill (0.10%) |
| `DEFAULT_FX_LEVERAGE` | `10` | forex leverage when an order doesn't give one (capped by the pair's `max_leverage`) |
| `STOP_OUT_LEVEL_PCT` | `50` | forex positions are force-closed (worst first) below this margin level |
| `MAX_QUOTE_AGE_MS` | `15000` | orders are refused when the latest price is older than this |
| `MARKET_DATA_MODE` | `auto` | `auto` (live where possible, simulator otherwise), `simulator`, `live`. See [Market data](#market-data) |
| `MARKET_TICK_MS` | `1000` | WebSocket price push interval |
| `BINANCE_BASE_URL` | `https://api.binance.com` | public crypto data, no key needed |
| `COINGECKO_API_KEY` | – | optional crypto fallback |
| `TWELVEDATA_API_KEY` / `ALPHAVANTAGE_API_KEY` / `EXCHANGERATE_API_KEY` | – | set one for live FX, otherwise FX is simulated. Twelve Data is recommended (real-time FX on its free plan); see [Live forex prices](#live-forex-prices) |
| `TWELVEDATA_CREDITS_PER_MINUTE` / `TWELVEDATA_CREDITS_PER_DAY` | `8` / `800` | your Twelve Data plan's limits (`0` = no daily cap); FX polling is paced to stay inside them |
| `AI_SIGNAL_ENGINE` | `hybrid` | `rules` (indicator scoring only) or `hybrid` (rules + LLM review; falls back to rules with no key) |
| `ANTHROPIC_API_KEY` / `LLM_MODEL` | – / `claude-opus-5-5` | optional LLM review of each signal |
| `LLM_EFFORT` | `low` | reasoning effort for the review: `low` … `max` (higher = slower, more tokens) |
| `LLM_TIMEOUT_MS` | `45000` | after this the rules result is used |
| `SIGNAL_TTL_MINUTES` | `10080` | upper cap on signal lifetime (each timeframe lives 30 bars: 1m = 30 min … 1D = 30 days) |

## Running the tests

```bash
cd server && npm test                 # 31 tests
cd client && npm test && npm run lint # 9 tests + ESLint (React hooks rules)
```

### End-to-end tests

Both run against a **running** server. Use simulator mode so prices move and fills are predictable, and a development database: each run registers throwaway users (`e2e-…@example.test`), and the stop-out check edits one of its own positions. Both refuse a `NODE_ENV=production` config. `npm run db:reset` clears it all.

```bash
# terminal 1 – raise the per-IP limits: every request comes from localhost
cd server && MARKET_DATA_MODE=simulator RATE_LIMIT_MAX=5000 AUTH_RATE_LIMIT_MAX=500 npm start

# terminal 2
npm run test:e2e      # API: 72 checks
npm run test:ui       # browser: 31 checks
```

- **`test:e2e`** (`server/test/e2e/api.e2e.js`) covers: registration, market and limit orders, previews, the order validation rules (step, tick, leverage, spot shorts, funds, SL/TP side), idempotent `clientOrderId`, netting and partial closes, P&L and fees, ledger replay against the wallet balance, 20 concurrent orders on one wallet, limit fills, stop-loss and stop-out by the risk engine, signals → orders, and per-user WebSocket events. Point it elsewhere with `E2E_BASE_URL`. It reads the database through `server/.env`.
- **`test:ui`** (`client/e2e/ui.e2e.mjs`) drives Chromium through:
  - sign-in and register validation, and the demo account
  - watchlist, chart and live prices
  - the order ticket, including AI-signal prefill and confirmation
  - limit orders, SL/TP edits and partial closes
  - the portfolio, history and signals pages, and the mobile layout
  - sign-out
  - zero console errors

  It defaults to the Vite dev server (`E2E_BASE_URL=http://localhost:5173`); set `E2E_BASE_URL=http://localhost:4100` to test the production build served by the API. Screenshots go to `client/e2e/screenshots/` (git-ignored; override with `E2E_SCREENSHOTS`). It needs Playwright, which is not a dependency: `cd client && npm i --no-save playwright && npx playwright install chromium`. Or point `PLAYWRIGHT_MODULE` at an existing install.

The default limits (300 requests per minute, and 20 failed sign-ins per 15 minutes, per IP) are meant for real users. One UI run uses about half the per-minute budget and deliberately tries a wrong password, so repeated runs against a server with default limits end in `429 Too many requests`. The UI test says so when it happens.

### Unit tests

Server: 31 unit tests cover the indicators (including Wilder's RSI worked example), the scoring rules (uptrend → BUY, downtrend → SELL, choppy → HOLD), the LLM guardrails, the simulator's gap bridge, candle aggregation, the position maths (weighted average entry, partial closes, flips, USD/JPY conversion, margin, fees) and the order rules (quantity step, tick size, leverage caps). They need no database or network. Client: the money/price formatters (including the `-$0.00` trap) and the order-ticket maths (cost, margin, USD/JPY conversion, closing orders, validation messages).

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Server exits with a list of `.env` problems | it validates every setting at startup; fix the named variables (most often the JWT secrets: 32+ chars and different) |
| `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` or `ER_ACCESS_DENIED` | see [MySQL 8 authentication](#mysql-8-authentication); check `DB_USER` / `DB_PASSWORD` |
| `/api/health` returns 503 `degraded` | MySQL is down or tables are missing: start MySQL, run `npm run db:init` |
| `EADDRINUSE :4100` or Vite picks another port | something already runs there; stop it or set `PORT` (and `VITE_API_PROXY` to match) |
| Signed out on every reload | the refresh cookie isn't reaching the API: use the same origin (Vite proxy in dev, or the API serving `client/dist`). With HTTPS in production set `COOKIE_SECURE=true`; on plain `http://` leave it `false` |
| Header shows the feed as **Offline** | the WebSocket can't connect: a proxy must forward `Upgrade` on `/ws`, and a cross-origin client must be in `CLIENT_ORIGIN` |
| `429 Too many requests` | per-IP rate limits; see the end-to-end tests note above. Behind a proxy the API must see real client IPs (`X-Forwarded-For`) |
| Log shows `BINANCE unavailable … HTTP 451` | Binance blocks some regions. In `auto` mode crypto falls back to CoinGecko (then the simulator) on its own; set `BINANCE_BASE_URL` to a regional endpoint you may use, or ignore it |
| `Price for … is stale` when ordering | no quote newer than `MAX_QUOTE_AGE_MS`; with `MARKET_DATA_MODE=live` and no reachable provider prices stop. Use `auto` |
| http://localhost:4100/ returns a JSON 404 | the client isn't built (`npm run build`) or `SERVE_CLIENT=false`; the startup log says which |

---

## API reference

All endpoints are under `/api`. 🔒 = needs `Authorization: Bearer <accessToken>`.

### Auth

| Method & path | Body | Result |
|---|---|---|
| `POST /auth/register` | `{ email, password, displayName }` | `201 { user, accessToken }` + refresh cookie. Creates a USD wallet funded with `STARTING_BALANCE_USD` and a starter watchlist. Password: 8–128 chars with a letter and a digit |
| `POST /auth/login` | `{ email, password }` | `200 { user, accessToken }` + refresh cookie |
| `POST /auth/refresh` | – (uses the cookie) | `200 { user, accessToken }` + a **new** refresh cookie |
| `POST /auth/logout` | – | `204`, refresh token revoked, cookie cleared |
| 🔒 `GET /auth/me` | – | `{ user, wallets: [{ currency, balance, reserved, available }] }` |
| `GET /auth/demo` | – | `{ available }`: whether the demo login exists (the login page shows its button only then) |

- **Access token**: JWT (HS256), 15 minutes by default. The client keeps it in memory and sends it as a Bearer header.
- **Refresh token**: random, opaque, in an `HttpOnly`, `SameSite=Strict` cookie scoped to `/api/auth`. The database stores only its HMAC hash. Each refresh **rotates** it. If an already-rotated token is presented again, that looks like theft: **every session of that user is revoked** (`401 REFRESH_TOKEN_REUSED`).
- Login answers in the same time whether or not the email exists, so it can't be used to find accounts. Auth routes have their own stricter rate limit.

### Market data

| Method & path | Result |
|---|---|
| `GET /market/assets?type=CRYPTO\|FOREX` | pairs with trading rules (precision, pip, lot size, leverage) and the live `quote` |
| `GET /market/assets/:symbol` | one pair. URL symbols use a dash: `BTC-USD`, `EUR-USD` |
| `GET /market/quotes` | every quote: `bid`, `ask`, `price` (mid), `spread`, `spreadPips`, `change24h`, `changePct24h`, `high24h`, `low24h`, `volume24h`, `source`, `ts` |
| `GET /market/candles/:symbol?timeframe=1m\|5m\|1h\|1D&limit=300&before=<unix s>` | OHLCV oldest → newest, `time` in unix seconds (ready for `lightweight-charts`). The live current bar is included. Use `before` to page back |
| `GET /market/status` | mode, provider health, source per asset |
| 🔒 `GET /market/watchlist` | the user's watchlist with quotes |
| 🔒 `PUT /market/watchlist/:symbol` / `DELETE …` | add / remove (`204`, idempotent) |

### WebSocket `ws://<host>/ws`

Market data is public. Connections from origins not in `CLIENT_ORIGIN` are refused. Send an `auth` message with your access token to also receive your own account events.

```jsonc
// server → client
{ "type": "snapshot", "quotes": [ … ] }                       // on connect
{ "type": "quotes",   "quotes": [ … ] }                       // every MARKET_TICK_MS
{ "type": "candle",   "symbol": "BTC-USD", "timeframe": "1m", "candle": { "time", "open", "high", "low", "close", "volume" } }
// client → server
{ "type": "subscribe",   "symbol": "BTC-USD", "timeframe": "1m" }   // max 20 per connection
{ "type": "unsubscribe", "symbol": "BTC-USD", "timeframe": "1m" }
{ "type": "ping" }                                                  // → { "type": "pong" }
{ "type": "auth", "token": "<accessToken>" }                        // → { "type": "authenticated", "userId" }
// account events (after auth; re-send auth with a fresh token when it expires)
{ "type": "account", "event": "order_filled", "data": { "order", "trades", "position" } }
//  events: order_open, order_filled, order_expired, order_cancelled, order_rejected,
//          position_updated, position_closed (SL/TP), stop_out
```

### AI signals (🔒 all)

| Method & path | Result |
|---|---|
| `POST /signals/generate` `{ symbol, timeframe, force? }` | `201 { signal, reused: false, meta: { llm }, disclaimer }`. If a signal for the same pair and timeframe was made very recently (30 s for 1m up to 1 h for 1D), returns it with `200, reused: true` instead, unless `force: true`. Limited to 30 per user per 10 minutes |
| `GET /signals?symbol=&timeframe=&direction=&status=&mine=true&limit=20&cursor=` | `{ items, nextCursor }`, newest first |
| `GET /signals/:id` | one signal |

A signal looks like this:

```jsonc
{
  "id": 12, "symbol": "ETH/USD", "timeframe": "1h",
  "direction": "BUY", "confidence": 80,             // BUY | SELL | HOLD, 0–100
  "priceAtSignal": 1463.96,
  "entryLow": 1453.1, "entryHigh": 1467.58,
  "stopLoss": 1427.74, "takeProfit1": 1518.29, "takeProfit2": 1554.5, "riskReward": 2.5,
  "score": 0.41,                                     // raw weighted score, −1 … +1
  "indicators": { "rsi14": 61.2, "macd": { … }, "ema": { "ema20", "ema50", "ema200", "crossover" },
                  "atr14": …, "bollinger": { … }, "volumeZ": 1.3, "volatility": { "regime": "NORMAL" },
                  "components": { "trend": 0.8, "macd": 0.4, … } },
  "rationale": "Bullish setup on ETH/USD (score 0.41): EMA20 is above EMA50 …",
  "engine": "RULES",                                 // or HYBRID when the LLM reviewed it
  "status": "ACTIVE",                                // → EXPIRED | HIT_TP | HIT_SL
  "expiresAt": "…", "createdAt": "…"
}
```

HOLD signals have no entry, stop or targets. Here, `confidence` means how sure the engine is that there is **no** clear edge.

### Orders (🔒 all)

| Method | Path | Notes |
|---|---|---|
| POST | `/orders` | Place an order. **201** `{ order, trades, position }`; **200** with `idempotent: true` if `clientOrderId` was already used. 60 per minute per user |
| POST | `/orders/preview` | Same body. Returns estimated price, notional (quote currency and USD), margin, fee, free margin before/after, the effect on the position, and `ok` + `reasons[]`. Writes nothing |
| GET | `/orders?status=&symbol=&limit=&cursor=` | Newest first; pass `nextCursor` back as `cursor` |
| GET | `/orders/:id` | Order with its fills and position |
| DELETE | `/orders/:id` | Cancel an `OPEN` limit order (its reserve is released) |

```jsonc
// POST /api/orders
{
  "symbol": "EUR-USD", "side": "BUY", "type": "LIMIT",   // MARKET | LIMIT
  "quantity": 10000, "limitPrice": 1.08500,              // limitPrice only for LIMIT
  "timeInForce": "GTC",                                  // GTC (rest until filled/cancelled) | IOC
  "leverage": 20,                                        // forex ≤ 30, crypto must be 1 (spot)
  "stopLoss": 1.08200, "takeProfit": 1.09100,            // optional, set on the resulting position
  "clientOrderId": "ticket-7f3a",                        // optional idempotency key
  "signalId": 42, "confirmed": true                      // from an AI signal: confirmed must be true
}
```

Common rejections (422): `INSUFFICIENT_FUNDS` (with `details.required` / `details.available`), `INSUFFICIENT_POSITION` (selling crypto you don't hold), `INVALID_QUANTITY`, `INVALID_PRICE`, `LEVERAGE_TOO_HIGH`, `INVALID_PROTECTION`, `CONFIRMATION_REQUIRED`, `SIGNAL_MISMATCH`, `ORDER_NOT_CANCELLABLE`. A stale or missing price gives 503.

### Portfolio (🔒 all)

| Method | Path | Notes |
|---|---|---|
| GET | `/portfolio/summary` | balance, equity, unrealized P&L, reserved (positions margin + limit orders), free margin, margin level, realized P&L, fees, net deposits, total return and % |
| GET | `/portfolio/positions?status=OPEN\|CLOSED&symbol=&limit=&cursor=` | Open positions include `markPrice`, `unrealizedPnl`, `unrealizedPnlPct` (of margin) and `valueUsd` |
| GET | `/portfolio/positions/:id` | Position with all its fills |
| PATCH | `/portfolio/positions/:id` | `{ "stopLoss": 1.081, "takeProfit": null }`: set or clear (`null`) the levels; they must not trigger at the current price |
| POST | `/portfolio/positions/:id/close` | `{ "quantity"?: 5000 }`: close all or part at market |
| GET | `/portfolio/trades?symbol=&limit=&cursor=` | Fill history |
| GET | `/portfolio/transactions?type=&limit=&cursor=` | Wallet ledger: `RESERVE`, `RELEASE`, `REALIZED_PNL`, `FEE`, `ADJUSTMENT`, `DEPOSIT` … with `balanceAfter` / `reservedAfter` |

---

## Trading engine

**Accounts.** Each user has one USD wallet. `balance` is cash. `reserved` is the margin held by open positions plus the cash held by resting limit orders. **Free margin** = min(balance, equity) − reserved, where equity = balance + unrealized P&L. An order that opens or adds exposure must leave free margin ≥ 0.

**Assets.**
- **Crypto** (BTC, ETH, SOL) is **spot**: 1× only, the full cost is reserved, and you can only sell what you hold (open sell orders count against it).
- **Forex** allows long and short positions up to 30×. Margin = notional in USD ÷ leverage. P&L is worked out in the quote currency and converted to USD at the live rate: EUR/USD and GBP/USD are already in USD; USD/JPY P&L is divided by the USD/JPY rate.

**Positions.** You hold one net position per asset. An order on the same side adds to the position at a volume-weighted average entry. An order on the opposite side first reduces it, realizing P&L and releasing margin pro rata; anything left over opens a position the other way. That flip is recorded as two fills, one per position.

**Execution.**
- **MARKET** buys fill at the ask and sells at the bid.
- **LIMIT**: if marketable on arrival, it fills at once at the market price (never worse than the limit). Otherwise a **GTC** order rests as `OPEN` with its margin and fee reserved, and an **IOC** order expires.
- **Fees** are `TRADING_FEE_BPS` of notional (in USD) on every fill.

**Risk engine** (`riskEngine.js`, runs every second):
1. Fills resting limit orders once the market crosses them, at the limit price or better. If the account can no longer afford one, it is `REJECTED` and its reserve released.
2. Closes positions that hit their stop-loss or take-profit (longs checked against the bid, shorts against the ask). These close at market, so a gap can fill past the level; the orders are tagged `STOP_LOSS` / `TAKE_PROFIT`.
3. **Stop-out**: if an account's forex margin level falls below `STOP_OUT_LEVEL_PCT`, the forex position losing the most is closed (source `SYSTEM`), one per pass. The level is (balance − cash in crypto + forex unrealized P&L) ÷ forex margin. Crypto is fully paid for and is never liquidated.
4. **Negative balance protection**: a loss bigger than the account's cash is written off with an `ADJUSTMENT` ledger row, so the balance never goes below zero.

**Consistency.**
- Every change runs in one transaction that first locks the user's wallet row (`SELECT … FOR UPDATE`). Concurrent orders from the same user therefore run one at a time and can never spend the same cash.
- Lock order is always wallet → position → order. Deadlocks and lock-wait timeouts are retried automatically (`withTransaction`, READ COMMITTED).
- The ledger always replays exactly to `balance` and `reserved`, and `reserved` always equals open-position margin plus open-order reserves. The Phase 3 tests check this after every step, including 20 parallel orders when the account only has money for 3.
- Account events go out over the WebSocket only after the transaction commits.

> Databases created before Phase 3 had a `reserved ≤ balance` CHECK. `npm run db:init` upgrades it in place, and the migration is idempotent.

---

## The client

```
client/
├── index.html, vite.config.js (dev proxy), eslint.config.js
└── src/
    ├── main.jsx, App.jsx        # providers + routes (/login, /register, /, /portfolio, /history, /signals)
    ├── api/
    │   ├── client.js            # axios: in-memory access token, single-flight refresh on 401, ApiError
    │   ├── endpoints.js         # one function per API endpoint
    │   └── marketSocket.js      # WebSocket store: quotes, candle subscriptions, account events, reconnect
    ├── context/                 # Auth (session restore + token refresh), Assets, Account (event version), Toasts
    ├── hooks/                   # useQuote/useQuotes (useSyncExternalStore), useAsync, usePaged, useSummary
    ├── utils/                   # format.js (money/price/pct), orderMath.js (ticket estimates + validation)
    ├── components/
    │   ├── ui/                  # Button, Panel, DataTable, Modal (focus-trapped), Field, Tabs, Badge, States
    │   ├── layout/              # AppShell (nav, equity, feed status), Disclaimer
    │   ├── chart/PriceChart.jsx # candles + volume, live updates, position / order / signal price lines
    │   ├── trading/             # MarketList, SymbolHeader, OrderTicket, OrderConfirmModal
    │   ├── signals/             # SignalPanel, SignalCard
    │   └── portfolio/           # Positions / Orders / Trades / Ledger tables, SL-TP and close modals
    └── pages/                   # Auth, Terminal, Portfolio, History, Signals
```

**Terminal** (`/`) shows:
- **Market list**: all markets or your watchlist (star to add or remove), with flashing live prices and 24h change.
- **Chart**: lightweight-charts candles and volume in 1m / 5m / 1h / 1D. Price lines mark your entry, SL and TP, any resting limit orders, and (optionally) the AI signal's levels.
- **Order ticket** and **AI signal** panel.
- **Bottom tabs**: positions (live P&L, edit SL/TP, partial or full close), open orders (cancel), order history and trades.

**Order ticket.**
- Buy/Sell, Market/Limit (GTC/IOC), quantity with 25–100% presets, leverage slider (forex only), optional SL/TP.
- A live estimate of fill price, notional, margin or cost, fee and free margin, recomputed on every tick.
- Inline validation that matches the server's rules: quantity step and minimum, price tick, SL/TP side, spot oversell, free margin.
- Nothing is sent until you review a **confirmation dialog** built from `POST /orders/preview`.
- Each review carries a `clientOrderId`, so a double-click can't create two orders.
- After an order, SL/TP are cleared so they never carry over to the next order by accident.

**AI signal → order, with confirmation.**
1. Generate (or load) a signal for the selected market and timeframe. It shows direction, confidence, entry zone, stop-loss, two targets, R:R, the rationale and key indicators.
2. **Use in order ticket** prefills side, SL and TP1, plus a quantity sized to risk 1% of equity at the stop, capped at 25% of free margin. A banner marks the ticket as AI-prefilled.
3. The confirmation dialog then needs an explicit tick ("not financial advice") before **Confirm** is enabled, and the order is sent with `signalId` + `confirmed: true`. You can do the same from any card on the **Signals** page.

**Portfolio** (`/portfolio`):
- Equity, unrealised and realised P&L, fees, total return, free margin, and margin level against stop-out.
- A cumulative realised P&L curve (after fees) and an allocation donut.
- Open positions.

**History** (`/history`): orders (filter by market and status), trades, closed positions with net P&L, and the wallet ledger (filter by type). All lists page with "Load more".

**Live updates.** After sign-in the client sends its access token over the WebSocket and gets its own account events. Fills from the risk engine, rejections, SL/TP hits and stop-outs pop up as toasts and refresh every open view. The access token is refreshed every 12 minutes, and the WebSocket re-authenticates with it.

**States.** Every async view has loading, empty and error states (with retry), and background refreshes keep the current data on screen. The UI is a dark trading theme, laid out for desktop and collapsing to one column on phones.

---

## Market data

`MARKET_DATA_MODE` picks the source for each asset class:

| Class | Tried in order | Notes |
|---|---|---|
| Crypto | Binance public API → CoinGecko → simulator | Binance needs no key, but it blocks some regions (it returns HTTP 451 from US IPs; set `BINANCE_BASE_URL` to a mirror you're allowed to use). CoinGecko works without a key at a 30 s poll |
| Forex | TwelveData → Alpha Vantage → ExchangeRate-API → simulator | Used only if its key is set. Polls are spaced to fit each free tier (30 s, 20 min, 1 h). These providers give a mid price; the pair's typical spread is applied to get bid/ask |

- **`auto`** (default): uses live data where it can. If a provider fails 5 times in a row, that asset class switches to the simulator, which carries on from the last real price. It is retried every 5 minutes and switches back when it recovers.
- **`simulator`**: never touches the network.
- **`live`**: no simulator. An asset with no working provider shows as `UNAVAILABLE` and gets no quotes.
- Every quote and candle carries its `source` (`BINANCE`, `COINGECKO`, `TWELVEDATA`, …, `SIMULATOR`), so simulated data is always labelled.
- Ticks are aggregated into 1m, 5m, 1h and 1D candles in memory and saved to MySQL every 2 s. On start-up, the gap since the last stored candle is filled from Binance klines when available, otherwise with a simulated path that ends at the current price. Binance's own OHLCV (with real volume) overwrites the last few bars every minute.
- **Sample history and live prices**: the seed's sample candles sit at illustrative price levels. The first time a live provider is used for an asset whose history is still all synthetic, that history is rescaled once to end at the live price, so charts and 24 h change make sense. History that contains any real provider data is never changed.

### Live forex prices

1. Get a free API key at https://twelvedata.com (the free Basic plan includes real-time forex; it is for personal, non-commercial use).
2. Put it in `server/.env`: `TWELVEDATA_API_KEY=your-key`. On a paid plan also set `TWELVEDATA_CREDITS_PER_MINUTE` and `TWELVEDATA_CREDITS_PER_DAY=0`.
3. Restart the API. The log shows `FOREX: live data from TWELVEDATA (polled every 360s)` and quotes carry `"source": "TWELVEDATA"`.

Twelve Data charges one credit per symbol per call. The free plan allows 8 credits a minute and 800 a day (reset at midnight UTC), so 3 pairs can be polled about every 6 minutes. The server works that interval out from the credit settings and keeps 10% spare for restarts. Between polls the last real price is held, so forex moves in steps on the free plan; a paid plan polls as often as its per-minute limit allows. The key is sent in the `Authorization` header, never in a URL. If the provider fails 5 times in a row (for example the daily credits run out), `auto` mode simulates forex from the last real price and switches back when the provider recovers.

## AI signal engine

1. **Indicators** from the last 300 candles (at least 60 needed): EMA 20/50/200 and crossovers, RSI 14 (Wilder), MACD 12/26/9, ATR 14, Bollinger 20/2, 10-bar rate of change, volume z-score and a volatility regime (current vs. typical realised volatility).
2. **Rule-weighted score** in −1 … +1. Weights: trend 0.30, MACD 0.25, RSI 0.20, momentum and volume 0.15, Bollinger position 0.10. A score of +0.18 or more gives BUY, −0.18 or less gives SELL, anything between is HOLD. Confidence grows with the size of the score and how many components agree, and is cut in high volatility. It is always between 5 and 95; the engine never claims certainty.
3. **Levels from ATR and recent swings**: an entry zone around the price; a stop beyond the 20-bar swing (between 1.5 and 3 ATR away); target 1 at 1.5× the risk; target 2 at 2.5–4× the risk. Targets are capped at +100% / −50% of price. Prices are rounded to the pair's tick size.
4. **Optional LLM review** (`AI_SIGNAL_ENGINE=hybrid` and `ANTHROPIC_API_KEY` set). Claude (`LLM_MODEL`, default `claude-opus-5-5`) receives only numbers: the indicators, the last 30 closes and the proposed signal. It returns structured JSON (direction, confidence, rationale, key risks). Code then applies guardrails:
   - the LLM can **agree** or **downgrade to HOLD**. It cannot create a trade the rules didn't propose, or flip BUY ↔ SELL; any disagreement gives HOLD;
   - its confidence is held within ±15 of the rules' confidence;
   - entry, stop and targets always come from the rules engine.

   The request turns on server-side refusal fallbacks (`fallbacks: "default"`), so a rare policy refusal is retried on a fallback model within the same call. On any LLM error (timeout, rate limit, bad key, refusal) the rules signal is saved as is, and `meta.llm.reason` says why.
5. **Lifecycle**: every 15 s, signals past `expiresAt` become `EXPIRED`. Active BUY/SELL signals become `HIT_SL` or `HIT_TP` (target 1) when the live bid (for longs) or ask (for shorts) crosses those levels.

---

## API conventions

- Every error response has the same shape, with the right HTTP status:
  ```json
  { "error": "VALIDATION_ERROR", "message": "Request validation failed", "details": [ { "path": "quantity", "message": "Must be > 0" } ] }
  ```
- Every SQL statement uses placeholders. Multi-step writes (orders, fills, wallet and position updates) run inside `withTransaction()` (`BEGIN` / `COMMIT` / `ROLLBACK`) with row locks.
- Every response carries an `X-Request-Id` header for tracing a request through the logs.
- Security: `helmet` headers, CORS limited to `CLIENT_ORIGIN`, rate limits (stricter on auth), a 100 kB JSON body limit, and refresh tokens stored hashed.
