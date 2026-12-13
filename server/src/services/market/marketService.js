/**
 * Market data service (singleton).
 *
 *  - Picks a data source per asset class from MARKET_DATA_MODE:
 *      crypto: Binance → CoinGecko → simulator
 *      forex:  TwelveData → Alpha Vantage → ExchangeRate-API → simulator
 *    In `auto` a provider that keeps failing is swapped for the simulator
 *    (continuing from the last real price) and re-probed every 5 minutes.
 *    In `live` there is no simulator: assets without a working provider
 *    are reported as UNAVAILABLE.
 *  - Ticks every MARKET_TICK_MS: updates quotes, aggregates 1m/5m/1h/1D
 *    candles in memory and emits 'quotes' / 'candles' events (WebSocket).
 *  - Fills the gap between the last stored candle and "now" on startup
 *    (provider klines when available, otherwise a simulated bridge).
 *  - Flushes changed candles to MySQL every 2 s; 24 h stats every 30 s.
 */
import { EventEmitter } from 'node:events';
import { config } from '../../config/env.js';
import { pool, query } from '../../db/pool.js';
import {
  TIMEFRAMES,
  TIMEFRAME_SECONDS,
  bucketStart,
  num,
  roundToTick,
  toUrlSymbol,
} from '../../utils/numbers.js';
import { CandleBook } from './candleBook.js';
import { simulateStep, simulateVolume, simulateSpread, bridgeBars, driftPrice } from './simulator.js';
import { createBinanceProvider } from './providers/binance.js';
import { createCoinGeckoProvider } from './providers/coingecko.js';
import {
  createTwelveDataProvider,
  createAlphaVantageProvider,
  createExchangeRateProvider,
} from './providers/forex.js';

const MAX_BACKFILL_BARS = 500;
const FLUSH_MS = 2000;
const STATS_MS = 30_000;
const KLINE_RESYNC_MS = 60_000;
const REPROBE_MS = 5 * 60_000;
const FAILS_BEFORE_FALLBACK = 5;

const log = (...args) => console.log('[market]', ...args);
const warn = (...args) => console.warn('[market]', ...args);

class MarketService extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(50);
    this.assets = []; // normalised asset rows
    this.byId = new Map();
    this.bySymbol = new Map();
    this.quotes = new Map(); // assetId -> quote
    this.stats = new Map(); // assetId -> { open24, high24, low24, volume24 }
    this.book = new CandleBook();
    this.feeds = []; // { provider, assetClass, assetIds, keyOf, pollMs, failures, healthy, lastOkAt, lastError }
    this.feedOf = new Map(); // assetId -> feed (null = simulator)
    this.live = new Map(); // assetId -> { bid, ask, ts }
    this.timers = [];
    this.started = false;
    this.lastTickAt = null;
  }

  // ───────────────────────────────── lifecycle ─────────────────────────────────
  async start() {
    if (this.started) return;
    await this.#loadAssets();
    await this.#selectFeeds();
    await this.#alignSampleHistory();
    await this.#loadLatestBars();
    await this.#backfillGaps();
    await this.#flush();
    await this.#refreshStats();
    this.#initQuotes();

    this.#every(config.market.tickMs, () => this.#tick());
    this.#every(FLUSH_MS, () => this.#flush());
    this.#every(STATS_MS, () => this.#refreshStats());
    for (const feed of this.feeds) {
      this.#every(feed.pollMs, () => this.#poll(feed));
      if (feed.provider.supportsCandles) this.#every(KLINE_RESYNC_MS, () => this.#resyncKlines(feed));
    }
    if (config.market.mode !== 'simulator') this.#every(REPROBE_MS, () => this.#reprobe());

    this.started = true;
    log(
      `started (${config.market.mode} mode): ` +
        this.assets.map((a) => `${a.symbol}=${this.#sourceOf(a.id)}`).join(', ')
    );
  }

  async stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (this.started) await this.#flush().catch(() => {});
    this.started = false;
  }

  #every(ms, fn) {
    let running = false;
    const t = setInterval(async () => {
      if (running) return; // never overlap slow runs
      running = true;
      try {
        await fn();
      } catch (err) {
        warn(err.message);
      } finally {
        running = false;
      }
    }, ms);
    t.unref?.();
    this.timers.push(t);
  }

  // ──────────────────────────────── public API ────────────────────────────────
  getAssets({ type } = {}) {
    return this.assets.filter((a) => !type || a.assetType === type);
  }

  getAsset(symbol) {
    return this.bySymbol.get(String(symbol).toUpperCase()) ?? null;
  }

  getAssetById(id) {
    return this.byId.get(Number(id)) ?? null;
  }

  getQuote(assetId) {
    return this.quotes.get(Number(assetId)) ?? null;
  }

  getQuotes() {
    return this.assets.map((a) => this.quotes.get(a.id)).filter(Boolean);
  }

  /**
   * Candles for a chart / the signal engine, oldest → newest, with the live
   * (not yet flushed) current bar overlaid. `time` is unix seconds (UTC).
   */
  async getCandles(assetId, timeframe, { limit = 300, before } = {}) {
    const lim = Math.max(1, Math.min(1000, Number(limit) || 300));
    const params = [assetId, timeframe];
    let where = '';
    if (before) {
      where = 'AND open_time < ?';
      params.push(new Date(Number(before) * 1000));
    }
    params.push(lim);
    const [rows] = await pool.query(
      `SELECT UNIX_TIMESTAMP(open_time) AS t, open, high, low, close, volume
         FROM market_candles
        WHERE asset_id = ? AND timeframe = ? ${where}
        ORDER BY open_time DESC
        LIMIT ?`,
      params
    );
    const bars = rows.reverse().map((r) => ({
      time: Number(r.t),
      open: num(r.open),
      high: num(r.high),
      low: num(r.low),
      close: num(r.close),
      volume: num(r.volume),
    }));

    if (!before) {
      const cur = this.book.getCurrent(assetId, timeframe);
      if (cur) {
        const last = bars[bars.length - 1];
        if (last && last.time === cur.time) bars[bars.length - 1] = { ...cur };
        else if (!last || cur.time > last.time) bars.push({ ...cur });
        if (bars.length > lim) bars.shift();
      }
    }
    return bars;
  }

  getStatus() {
    return {
      mode: config.market.mode,
      tickMs: config.market.tickMs,
      lastTickAt: this.lastTickAt,
      feeds: this.feeds.map((f) => ({
        provider: f.provider.name,
        assetClass: f.assetClass,
        healthy: f.healthy,
        pollMs: f.pollMs,
        lastOkAt: f.lastOkAt,
        lastError: f.lastError,
      })),
      assets: this.assets.map((a) => ({ symbol: a.symbol, source: this.#sourceOf(a.id) })),
    };
  }

  // ──────────────────────────────── setup steps ────────────────────────────────
  async #loadAssets() {
    const rows = await query('SELECT * FROM assets WHERE is_active = 1 ORDER BY sort_order, symbol');
    // Average volume per second over the last 48 hourly bars, for the simulator.
    const volRows = await query(
      `SELECT asset_id, AVG(volume) AS v FROM (
         SELECT asset_id, volume,
                ROW_NUMBER() OVER (PARTITION BY asset_id ORDER BY open_time DESC) AS rn
           FROM market_candles WHERE timeframe = '1h') x
        WHERE rn <= 48 GROUP BY asset_id`
    );
    const volMap = new Map(volRows.map((r) => [Number(r.asset_id), num(r.v) / 3600]));

    this.assets = rows.map((r) => ({
      id: Number(r.id),
      symbol: r.symbol,
      urlSymbol: toUrlSymbol(r.symbol),
      assetType: r.asset_type,
      baseCurrency: r.base_currency,
      quoteCurrency: r.quote_currency,
      displayName: r.display_name,
      pricePrecision: Number(r.price_precision),
      qtyPrecision: Number(r.qty_precision),
      pipSize: num(r.pip_size),
      tickSize: num(r.tick_size),
      qtyStep: num(r.qty_step),
      minQty: num(r.min_qty),
      maxQty: num(r.max_qty),
      contractSize: num(r.contract_size),
      maxLeverage: num(r.max_leverage),
      defaultSpread: num(r.default_spread),
      simVolatility: num(r.sim_volatility),
      binanceSymbol: r.binance_symbol,
      coingeckoId: r.coingecko_id,
      fxSymbol: r.fx_symbol,
      volumePerSec: volMap.get(Number(r.id)) ?? 0,
    }));
    this.byId = new Map(this.assets.map((a) => [a.id, a]));
    this.bySymbol = new Map(this.assets.map((a) => [a.symbol, a]));
    if (!this.assets.length) throw new Error('No active assets in the database – run `npm run db:init`');
  }

  async #loadLatestBars() {
    const rows = await query(
      `SELECT c.asset_id, c.timeframe, UNIX_TIMESTAMP(c.open_time) AS t, c.open, c.high, c.low, c.close, c.volume
         FROM market_candles c
         JOIN (SELECT asset_id, timeframe, MAX(open_time) AS mt
                 FROM market_candles GROUP BY asset_id, timeframe) m
           ON m.asset_id = c.asset_id AND m.timeframe = c.timeframe AND m.mt = c.open_time`
    );
    for (const r of rows) {
      this.book.seed(Number(r.asset_id), r.timeframe, {
        time: Number(r.t),
        open: num(r.open),
        high: num(r.high),
        low: num(r.low),
        close: num(r.close),
        volume: num(r.volume),
      });
    }
  }

  /** Decide which provider (if any) serves each asset class. */
  async #selectFeeds() {
    const { mode } = config.market;
    if (mode === 'simulator') return;

    const crypto = this.assets.filter((a) => a.assetType === 'CRYPTO');
    const forex = this.assets.filter((a) => a.assetType === 'FOREX');

    const cryptoCandidates = [
      { provider: createBinanceProvider(config.market.binanceBaseUrl), keyOf: (a) => a.binanceSymbol, pollMs: Math.max(config.market.tickMs, 1000) },
      { provider: createCoinGeckoProvider(config.market.coingeckoKey), keyOf: (a) => a.coingeckoId },
    ];
    const fxCandidates = [
      config.market.twelveDataKey && {
        provider: createTwelveDataProvider(config.market.twelveDataKey, config.market.twelveDataCredits),
        keyOf: (a) => a.fxSymbol,
      },
      config.market.alphaVantageKey && { provider: createAlphaVantageProvider(config.market.alphaVantageKey), keyOf: (a) => a.fxSymbol },
      config.market.exchangeRateKey && { provider: createExchangeRateProvider(config.market.exchangeRateKey), keyOf: (a) => a.fxSymbol },
    ].filter(Boolean);

    for (const [assetClass, assets, candidates] of [
      ['CRYPTO', crypto, cryptoCandidates],
      ['FOREX', forex, fxCandidates],
    ]) {
      const eligible = (c) => assets.filter((a) => c.keyOf(a));
      let chosen = null;
      let firstQuotes = null;
      for (const c of candidates) {
        if (!eligible(c).length) continue;
        try {
          await c.provider.ping();
          // A real quote request proves the key/region works, and primes the
          // live prices (metered providers charge for every call).
          firstQuotes = await c.provider.quotes(eligible(c).map(c.keyOf));
          chosen = c;
          break;
        } catch (err) {
          warn(`${c.provider.name} unavailable for ${assetClass}: ${err.message}`);
        }
      }
      if (!chosen) {
        if (mode === 'live') warn(`no live provider for ${assetClass}; these assets are UNAVAILABLE in live mode`);
        else log(`${assetClass}: using the built-in simulator`);
        continue;
      }
      const feed = {
        provider: chosen.provider,
        assetClass,
        assetIds: eligible(chosen).map((a) => a.id),
        keyOf: chosen.keyOf,
        pollMs:
          chosen.pollMs ??
          Math.max(config.market.tickMs, chosen.provider.pollMsFor?.(eligible(chosen).length) ?? chosen.provider.minPollMs ?? 1000),
        failures: 0,
        healthy: true,
        lastOkAt: null,
        lastError: null,
      };
      this.feeds.push(feed);
      for (const id of feed.assetIds) this.feedOf.set(id, feed);
      this.#applyQuotes(feed, firstQuotes);
      log(`${assetClass}: live data from ${chosen.provider.name} (polled every ${Math.round(feed.pollMs / 1000)}s)`);
    }
  }

  /**
   * The seed ships SAMPLE candles at illustrative price levels. When a live
   * provider is active and an asset's history is still entirely synthetic
   * (SEED / SIMULATOR rows only), rescale that history once so it ends at the
   * live price – otherwise charts show a cliff and 24h change is meaningless.
   * History that already contains real provider data is never modified.
   */
  async #alignSampleHistory() {
    for (const asset of this.assets) {
      const live = this.live.get(asset.id);
      if (!live) continue;
      const [stats] = await query(
        `SELECT SUM(source NOT IN ('SEED', 'SIMULATOR')) AS real_rows,
                (SELECT close FROM market_candles
                  WHERE asset_id = ? AND timeframe = '1m' ORDER BY open_time DESC LIMIT 1) AS last_close
           FROM market_candles WHERE asset_id = ?`,
        [asset.id, asset.id]
      );
      const lastClose = num(stats.last_close);
      if (!lastClose || Number(stats.real_rows) > 0) continue;
      const factor = (live.bid + live.ask) / 2 / lastClose;
      if (Math.abs(factor - 1) < 0.002) continue;
      const res = await query(
        `UPDATE market_candles
            SET open = ROUND(open * ?, 10), high = ROUND(high * ?, 10),
                low = ROUND(low * ?, 10), close = ROUND(close * ?, 10)
          WHERE asset_id = ? AND source IN ('SEED', 'SIMULATOR')`,
        [factor, factor, factor, factor, asset.id]
      );
      log(`${asset.symbol}: rescaled ${res.affectedRows} sample candles ×${factor.toFixed(4)} to match the live price`);
    }
  }

  /** Fill each asset/timeframe from its newest stored bar up to the current bar. */
  async #backfillGaps() {
    const nowSec = Math.floor(Date.now() / 1000);
    for (const asset of this.assets) {
      const feed = this.feedOf.get(asset.id);

      // 1) Live klines when the provider supports them.
      if (feed?.healthy && feed.provider.supportsCandles) {
        try {
          for (const tf of TIMEFRAMES) {
            const cur = this.book.getCurrent(asset.id, tf);
            const step = TIMEFRAME_SECONDS[tf];
            const from = cur ? cur.time : nowSec - MAX_BACKFILL_BARS * step;
            const startTime = Math.max(from, bucketStart(nowSec, tf) - (MAX_BACKFILL_BARS - 1) * step);
            const bars = await feed.provider.candles(feed.keyOf(asset), tf, {
              startTimeSec: startTime,
              limit: MAX_BACKFILL_BARS,
            });
            this.book.upsertBars(asset.id, tf, bars, feed.provider.name);
          }
          continue;
        } catch (err) {
          warn(`kline backfill failed for ${asset.symbol} (${err.message}); simulating the gap instead`);
        }
      }

      // 2) Simulated bridge: every timeframe ends at the same "price now".
      const last1m = this.book.getCurrent(asset.id, '1m');
      const lastPrice = last1m?.close ?? this.book.getCurrent(asset.id, '1D')?.close;
      if (!lastPrice) {
        warn(`${asset.symbol} has no candles at all – seed the database`);
        continue;
      }
      const live = this.live.get(asset.id);
      const priceNow = live ? (live.bid + live.ask) / 2 : driftPrice(lastPrice, asset.simVolatility, nowSec - (last1m?.time ?? nowSec));

      for (const tf of TIMEFRAMES) {
        const cur = this.book.getCurrent(asset.id, tf);
        const step = TIMEFRAME_SECONDS[tf];
        const nowBucket = bucketStart(nowSec, tf);
        if (!cur || cur.time >= nowBucket) continue;
        const firstMissing = Math.max(cur.time + step, nowBucket - (MAX_BACKFILL_BARS - 1) * step);
        const count = (nowBucket - firstMissing) / step + 1;
        const bars = bridgeBars({
          fromClose: cur.close,
          toClose: priceNow,
          startTime: firstMissing,
          count,
          timeframe: tf,
          annualVol: asset.simVolatility,
          volumePerSec: asset.volumePerSec,
        });
        this.book.upsertBars(asset.id, tf, bars, 'SIMULATOR');
      }
    }
  }

  #initQuotes() {
    for (const a of this.assets) {
      const live = this.live.get(a.id);
      if (live) {
        this.#setQuote(a, live.bid, live.ask, this.feedOf.get(a.id).provider.name);
        continue;
      }
      if (config.market.mode === 'live') continue; // no data, no quote
      const mid = this.book.getCurrent(a.id, '1m')?.close;
      if (!mid) continue;
      const { bid, ask } = simulateSpread(mid, a.defaultSpread);
      this.#setQuote(a, bid, ask, 'SIMULATOR');
    }
  }

  // ─────────────────────────────────── loops ───────────────────────────────────
  #sourceOf(assetId) {
    const feed = this.feedOf.get(assetId);
    if (feed?.healthy) return feed.provider.name;
    return config.market.mode === 'live' ? 'UNAVAILABLE' : 'SIMULATOR';
  }

  #tick() {
    const now = Date.now();
    const nowSec = Math.floor(now / 1000);
    const dtSec = config.market.tickMs / 1000;
    const quotes = [];
    const candles = [];

    for (const a of this.assets) {
      const source = this.#sourceOf(a.id);
      let bid;
      let ask;
      let volume = 0;

      if (source === 'SIMULATOR') {
        const prev = this.quotes.get(a.id)?.price ?? this.book.getCurrent(a.id, '1m')?.close;
        if (!prev) continue;
        const mid = simulateStep(prev, a.simVolatility, dtSec);
        ({ bid, ask } = simulateSpread(mid, a.defaultSpread));
        volume = simulateVolume(a.volumePerSec, dtSec);
      } else if (source === 'UNAVAILABLE') {
        continue;
      } else {
        const live = this.live.get(a.id);
        if (!live) continue;
        ({ bid, ask } = live);
      }

      const q = this.#setQuote(a, bid, ask, source, now);
      quotes.push(q);
      for (const u of this.book.applyTick(a.id, q.price, volume, nowSec, source)) {
        candles.push({ symbol: a.symbol, assetId: a.id, timeframe: u.timeframe, bar: u.bar });
      }
    }

    this.lastTickAt = new Date(now).toISOString();
    if (quotes.length) this.emit('quotes', quotes);
    if (candles.length) this.emit('candles', candles);
  }

  #setQuote(asset, rawBid, rawAsk, source, now = Date.now()) {
    const bid = roundToTick(rawBid, asset.tickSize, asset.pricePrecision);
    const ask = Math.max(bid, roundToTick(rawAsk, asset.tickSize, asset.pricePrecision));
    const price = (bid + ask) / 2;
    const st = this.stats.get(asset.id);
    const open24 = st?.open24 ?? null;
    const change24h = open24 ? price - open24 : null;
    const q = {
      assetId: asset.id,
      symbol: asset.symbol,
      urlSymbol: asset.urlSymbol,
      assetType: asset.assetType,
      bid,
      ask,
      price: Number(price.toFixed(asset.pricePrecision + 1)),
      spread: Number((ask - bid).toFixed(asset.pricePrecision)),
      spreadPips: Number(((ask - bid) / asset.pipSize).toFixed(1)),
      change24h: change24h === null ? null : Number(change24h.toFixed(asset.pricePrecision)),
      changePct24h: change24h === null ? null : Number(((change24h / open24) * 100).toFixed(2)),
      high24h: st ? Number(Math.max(st.high24, price).toFixed(asset.pricePrecision)) : null,
      low24h: st ? Number(Math.min(st.low24, price).toFixed(asset.pricePrecision)) : null,
      volume24h: st?.volume24 ?? null,
      source,
      ts: new Date(now).toISOString(),
    };
    this.quotes.set(asset.id, q);
    return q;
  }

  /** Store a provider result as the live bid/ask and mark the feed healthy. */
  #applyQuotes(feed, result) {
    const ts = Date.now();
    for (const id of feed.assetIds) {
      const a = this.byId.get(id);
      const r = result.get(feed.keyOf(a));
      if (!r) continue;
      const { bid, ask } = r.bid ? r : simulateSpread(r.mid, a.defaultSpread, () => 0.4); // fixed typical spread
      this.live.set(a.id, { bid, ask, ts });
    }
    if (!feed.healthy) log(`${feed.provider.name} recovered – switching ${feed.assetClass} back to live data`);
    feed.failures = 0;
    feed.healthy = true;
    feed.lastOkAt = new Date(ts).toISOString();
    feed.lastError = null;
  }

  async #poll(feed) {
    try {
      const result = await feed.provider.quotes(feed.assetIds.map((id) => feed.keyOf(this.byId.get(id))));
      this.#applyQuotes(feed, result);
    } catch (err) {
      feed.failures += 1;
      feed.lastError = err.message;
      if (feed.healthy && feed.failures >= FAILS_BEFORE_FALLBACK) {
        feed.healthy = false;
        warn(
          `${feed.provider.name} failed ${feed.failures}× (${err.message}); ` +
            (config.market.mode === 'auto'
              ? `simulating ${feed.assetClass} from the last real price until it recovers`
              : `${feed.assetClass} is UNAVAILABLE until it recovers`)
        );
      }
    }
  }

  /** Unhealthy feeds are polled less often; this nudges them every 5 min. */
  async #reprobe() {
    for (const feed of this.feeds) if (!feed.healthy) await this.#poll(feed);
  }

  /** Overwrite the last few bars with the provider's authoritative OHLCV (real volume). */
  async #resyncKlines(feed) {
    if (!feed.healthy) return;
    for (const id of feed.assetIds) {
      const a = this.byId.get(id);
      for (const tf of TIMEFRAMES) {
        const bars = await feed.provider.candles(feed.keyOf(a), tf, { limit: 3 });
        this.book.upsertBars(id, tf, bars, feed.provider.name);
      }
    }
  }

  async #flush() {
    const rows = this.book.takeDirty();
    for (let i = 0; i < rows.length; i += 500) {
      await pool.query(
        `INSERT INTO market_candles (asset_id, timeframe, open_time, open, high, low, close, volume, source)
         VALUES ? AS n
         ON DUPLICATE KEY UPDATE open = n.open, high = n.high, low = n.low,
                                 close = n.close, volume = n.volume, source = n.source`,
        [rows.slice(i, i + 500)]
      );
    }
  }

  async #refreshStats() {
    const since = new Date(Date.now() - 24 * 3600 * 1000);
    const rows = await query(
      `WITH w AS (
         SELECT asset_id, open, high, low, volume,
                ROW_NUMBER() OVER (PARTITION BY asset_id ORDER BY open_time) AS rn
           FROM market_candles
          WHERE timeframe = '5m' AND open_time >= ?)
       SELECT asset_id, MAX(CASE WHEN rn = 1 THEN open END) AS open24,
              MAX(high) AS high24, MIN(low) AS low24, SUM(volume) AS volume24
         FROM w GROUP BY asset_id`,
      [since]
    );
    for (const r of rows) {
      this.stats.set(Number(r.asset_id), {
        open24: num(r.open24),
        high24: num(r.high24),
        low24: num(r.low24),
        volume24: Number(num(r.volume24).toFixed(2)),
      });
    }
  }
}

export const marketService = new MarketService();
