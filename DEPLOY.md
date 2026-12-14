# Putting TradeSignal AI online

The app is one Docker image: the Node server serves the API, the WebSocket and
the built React client on one port. A deployment needs three things:

1. **The app**, running all the time as **one** instance. The price feed, the
   order/stop-loss engine and the WebSocket all live in that one process, so
   don't scale it to several copies.
2. **A MySQL 8 database.**
3. **HTTPS.** Sign-in keeps people logged in with a secure cookie, which
   browsers only send over HTTPS.

Two ways to get there:

| | A. Railway | B. Your own server (VPS) |
|---|---|---|
| Effort | Easiest. Click-through, no server to look after | About 20 minutes; you look after the server |
| Cost | Usage-based, roughly US $5–10/month | From about US $5/month (Hetzner, DigitalOcean…) plus a domain if you want one |
| Address | `https://<name>.up.railway.app`, or your own domain | Your domain, or `https://<server-ip>.sslip.io` |
| HTTPS | Automatic | Automatic (Caddy + Let's Encrypt) |

Hosts that only run static sites or short-lived functions (Vercel, Netlify,
GitHub Pages) can't run this app: it needs a process that stays up and holds
WebSocket connections. Free tiers that put the app to sleep when idle (such as
Render's) stop the price feed and the stop-loss engine while it sleeps.

---

## A. Railway

1. Sign in at railway.com with your GitHub account, and let Railway access the
   `Electron-app` repository.
2. **New Project → Deploy from GitHub repo →** pick `Electron-app`. Railway
   finds `railway.json` and builds the `Dockerfile`. The first deploy fails
   until the variables below are set; that's expected.
3. In the same project: **+ New → Database → MySQL**.
4. Open the app service → **Variables** and add these (the `${{MySQL.…}}`
   values are references Railway fills in from the database service; use the
   name your MySQL service actually has):

   ```
   NODE_ENV=production
   PORT=4100
   COOKIE_SECURE=true
   DB_HOST=${{MySQL.MYSQLHOST}}
   DB_PORT=${{MySQL.MYSQLPORT}}
   DB_USER=${{MySQL.MYSQLUSER}}
   DB_PASSWORD=${{MySQL.MYSQLPASSWORD}}
   DB_NAME=${{MySQL.MYSQLDATABASE}}
   DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true
   DB_TRUSTED_NETWORK=true
   JWT_ACCESS_SECRET=<64 random hex characters>
   JWT_REFRESH_SECRET=<a different 64 random hex characters>
   ```

   Make each secret with `openssl rand -hex 32` (or Railway's "generate"
   button). `DB_TRUSTED_NETWORK=true` is safe here because the app reaches
   MySQL over Railway's private network, not the internet.

   Optional: `TWELVEDATA_API_KEY` (live forex), `COINGECKO_API_KEY`,
   `ANTHROPIC_API_KEY` (see "Costs" below), `SEED_DEMO_USER=true` (public demo
   login).
5. App service → **Settings → Networking → Generate Domain**, with target port
   **4100** (it must match `PORT` above; Railway otherwise picks its own port). Then add one more
   variable with that address: `CLIENT_ORIGIN=https://<name>.up.railway.app`.
6. Redeploy. When the deploy log shows `[api] TradeSignal AI listening…`, open
   the address. `https://<name>.up.railway.app/api/health` should say
   `"status":"ok"`.

Every push to `main` redeploys automatically. On first start the app creates
the tables and loads the starting data. Later starts only apply schema changes,
so your users' data is kept.

To use your own domain: Settings → Networking → Custom Domain, add the DNS
record Railway shows you, and add the domain to `CLIENT_ORIGIN`
(comma-separated).

---

## B. Your own server with Docker Compose

`docker-compose.yml` runs three containers: MySQL, the app, and Caddy, which
gets a free HTTPS certificate and renews it.

1. **Create a server.** Ubuntu 24.04, 1 GB RAM or more (2 GB is comfortable),
   ports 80 and 443 open.
2. **Choose the address.**
   - Your own domain: add a DNS **A record** for it (e.g. `trade.example.com`)
     pointing at the server's IP address.
   - No domain: use `<server-ip>.sslip.io` (e.g. `203.0.113.10.sslip.io`). It
     points at your IP automatically and works with HTTPS.
3. **Install Docker and get the code** (on the server):

   ```bash
   curl -fsSL https://get.docker.com | sh
   git clone https://github.com/electron1966/Electron-app.git
   cd Electron-app
   ```
4. **Configure:**

   ```bash
   cp .env.production.example .env
   for v in MYSQL_ROOT_PASSWORD MYSQL_PASSWORD JWT_ACCESS_SECRET JWT_REFRESH_SECRET; do
     sed -i "s/^$v=.*/$v=$(openssl rand -hex 32)/" .env
   done
   nano .env        # set DOMAIN, and any optional keys
   ```

5. **Start:**

   ```bash
   docker compose up -d --build
   docker compose logs -f app      # Ctrl+C to stop watching
   ```

   The first build takes a few minutes. When the log shows
   `[api] TradeSignal AI listening…`, open `https://<your DOMAIN>`.

**Update to the latest code:** `git pull && docker compose up -d --build`

**Back up the database:**

```bash
docker compose exec db sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" tradesignal' > backup-$(date +%F).sql
```

MySQL's data lives in the `db-data` Docker volume, so it survives restarts and
rebuilds. `docker compose down -v` deletes it.

---

## Things to know before going public

- **Demo login.** Public deployments leave out the demo account by default
  (`SEED_DEMO_USER=false`), because its password is in the README. The login
  page only shows "Use the demo account" when that account exists.
- **Costs.** With `ANTHROPIC_API_KEY` set, every signal anyone generates
  calls the Claude API and is billed to that key. Signups are open and each
  user may generate up to 30 signals per 10 minutes. Leave the key empty to use
  the rule-based engine only, which costs nothing.
- **Market data.** Crypto uses CoinGecko's free API. Forex is simulated
  unless `TWELVEDATA_API_KEY` is set. Twelve Data's free plan is for personal,
  non-commercial use only, and refreshes forex every 6 minutes.
- **Paper trading only.** Nobody trades real money. The app shows this
  disclaimer on every page.
- **Rate limits** are per visitor IP. The app trusts exactly one proxy in
  front of it (Caddy, or Railway's edge), which is how both options above are
  set up.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Deploy log: `[config] Invalid environment configuration` | It lists each missing or wrong variable. Most often a JWT secret is missing or the two are the same. |
| `Cannot connect to MySQL: PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` | Set `DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true` and `DB_TRUSTED_NETWORK=true` (private-network MySQL), or `DB_SSL=true` for a MySQL reached over the internet. |
| Logged out on every page reload | The site isn't on HTTPS, or `COOKIE_SECURE` isn't `true`. |
| Caddy log: certificate errors | The domain's DNS doesn't point at this server yet, or ports 80/443 are closed. |
| Railway: "Application failed to respond" | The deploy log's `listening on http://localhost:<port>` must match the domain's target port (Settings → Networking). Set `PORT=4100` and use 4100 for the domain. If the log shows a crash instead, fix the error it names. |
| Prices never move / "connecting…" | A proxy in front isn't forwarding WebSockets on `/ws`. Caddy and Railway do this automatically. |
