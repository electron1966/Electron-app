/**
 * In-memory OHLCV aggregation for every asset × timeframe.
 * Ticks update the current bar of each timeframe; changed bars are tracked
 * as "dirty" and periodically upserted to MySQL by the market service.
 */
import { TIMEFRAMES, bucketStart } from '../../utils/numbers.js';

const key = (assetId, tf) => `${assetId}|${tf}`;
const r10 = (x) => Number(x.toFixed(10));

export class CandleBook {
  constructor() {
    this.current = new Map(); // assetId|tf -> bar
    this.dirty = new Map(); // assetId|tf|time -> { assetId, timeframe, bar, source }
  }

  getCurrent(assetId, tf) {
    return this.current.get(key(assetId, tf)) ?? null;
  }

  /** Initialise from the newest stored bar (no dirty mark). */
  seed(assetId, tf, bar) {
    this.current.set(key(assetId, tf), { ...bar });
  }

  #markDirty(assetId, tf, bar, source) {
    this.dirty.set(`${assetId}|${tf}|${bar.time}`, { assetId, timeframe: tf, bar: { ...bar }, source });
  }

  /**
   * Apply one tick to every timeframe.
   * @returns [{ timeframe, bar }] the bars that changed
   */
  applyTick(assetId, price, volume, tsSec, source) {
    const updates = [];
    for (const tf of TIMEFRAMES) {
      const start = bucketStart(tsSec, tf);
      let bar = this.current.get(key(assetId, tf));
      if (bar && start < bar.time) continue; // clock went backwards; ignore
      if (!bar || start > bar.time) {
        const open = bar ? bar.close : price;
        bar = { time: start, open, high: Math.max(open, price), low: Math.min(open, price), close: price, volume: 0 };
        this.current.set(key(assetId, tf), bar);
      }
      bar.high = Math.max(bar.high, price);
      bar.low = Math.min(bar.low, price);
      bar.close = price;
      bar.volume += volume;
      this.#markDirty(assetId, tf, bar, source);
      updates.push({ timeframe: tf, bar: { ...bar } });
    }
    return updates;
  }

  /** Insert/overwrite whole bars (backfill or provider klines). */
  upsertBars(assetId, tf, bars, source) {
    const cur = this.current.get(key(assetId, tf));
    let newest = cur;
    for (const b of bars) {
      this.#markDirty(assetId, tf, b, source);
      if (!newest || b.time >= newest.time) newest = { ...b };
    }
    if (newest && newest !== cur) this.current.set(key(assetId, tf), newest);
  }

  /** Drain dirty bars as DB rows. */
  takeDirty() {
    const rows = [];
    for (const { assetId, timeframe, bar, source } of this.dirty.values()) {
      const high = Math.max(bar.high, bar.open, bar.close);
      const low = Math.min(bar.low, bar.open, bar.close);
      rows.push([
        assetId,
        timeframe,
        new Date(bar.time * 1000),
        r10(bar.open),
        r10(high),
        r10(low),
        r10(bar.close),
        Number(Math.max(0, bar.volume).toFixed(8)),
        source,
      ]);
    }
    this.dirty.clear();
    return rows;
  }
}
