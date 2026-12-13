# TradeSignal AI – one image: the API serves the built client on one port.
#   docker build -t tradesignal-ai .
# Configure with environment variables (see server/.env.example and DEPLOY.md).

# ── 1. Build the React client ─────────────────────────────────────
FROM node:22-alpine AS client
WORKDIR /app/client
COPY client/package.json client/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY client/ ./
RUN npm run build

# ── 2. Server production dependencies ─────────────────────────────
FROM node:22-alpine AS server-deps
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ── 3. Runtime ────────────────────────────────────────────────────
FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=4100 \
    SERVE_CLIENT=true
WORKDIR /app
COPY --from=server-deps /app/server/node_modules server/node_modules
COPY server/package.json server/
COPY server/src server/src
COPY server/scripts server/scripts
COPY server/db server/db
COPY --from=client /app/client/dist client/dist

USER node
WORKDIR /app/server
EXPOSE 4100
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health/live" >/dev/null || exit 1

# Create/upgrade the schema (seeding only an empty database), then start.
CMD ["sh", "-c", "node scripts/db-init.js --wait --seed-if-empty && exec node src/index.js"]
