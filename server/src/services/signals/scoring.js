/**
 * Rule-weighted signal scoring.
 *
 * Five components, each scored in [-1, +1] (negative = bearish):
 *
 *   trend      0.30  EMA20 vs EMA50 (in ATRs), plus price vs EMA200
 *   macd       0.25  histogram size (in ATRs) and whether it is growing
 *   rsi        0.20  momentum between 30–70, mean-reversion at the extremes
 *                    (softened when the extreme agrees with a strong trend)
 *   momentum   0.15  10-bar rate of change vs volatility, amplified/damped by volume
 *   bollinger  0.10  riding the band vs. stretched beyond it
 *
 * score = Σ weight × component, in [-1, +1].
 *   score ≥ +0.18 → BUY,  score ≤ -0.18 → SELL, otherwise HOLD.
 *
 * Levels (BUY; SELL mirrors):
 *   entry zone  price − 0.3·ATR … price + 0.1·ATR
 *   stop-loss   below the 20-bar swing low (−0.2·ATR) or 1.5·ATR, whichever is
 *               further, but never more than 3·ATR from price
 *   TP1         1.5 × risk;  TP2  2.5 × risk, or the 50-bar high if further (≤ 4 × risk)
 *               targets are capped at +100% (longs) / −50% (shorts) of price
 */
import { ema, rsi, macd, atr, bollinger, roc, zScoreLast, realizedVol, last } from './indicators.js';
import { clamp, roundToTick } from '../../utils/numbers.js';

export const MIN_CANDLES = 60;
export const WEIGHTS = Object.freeze({ trend: 0.3, macd: 0.25, rsi: 0.2, momentum: 0.15, bollinger: 0.1 });
export const DIRECTION_THRESHOLD = 0.18;

const fmt = (x, dp) => Number(x).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });

/**
 * @param candles [{ time, open, high, low, close, volume }] oldest → newest
 * @param asset   market asset (tickSize, pricePrecision, symbol)
 * @param price   current mid price (defaults to the last close)
 */
export function scoreSignal(candles, asset, price = null) {
  if (candles.length < MIN_CANDLES) {
    const err = new Error(`At least ${MIN_CANDLES} candles are needed, found ${candles.length}`);
    err.code = 'INSUFFICIENT_DATA';
    throw err;
  }
  const closes = candles.map((c) => c.close);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const volumes = candles.map((c) => c.volume);
  const px = price ?? last(closes);
  const dp = asset.pricePrecision;

  // ── indicators ──
  const ema20s = ema(closes, 20);
  const ema50s = ema(closes, 50);
  const ema200 = last(ema(closes, 200));
  const ema20 = last(ema20s);
  const ema50 = last(ema50s);
  const rsi14 = last(rsi(closes, 14));
  const m = macd(closes);
  const hist = last(m.histogram);
  const histPrev = m.histogram[m.histogram.length - 2];
  const atr14 = last(atr(highs, lows, closes, 14));
  const bb = bollinger(closes, 20, 2);
  const bbMid = last(bb.mid);
  const bbUpper = last(bb.upper);
  const bbLower = last(bb.lower);
  const roc10 = last(roc(closes, 10));
  const volumeZ = volumes.some((v) => v > 0) ? zScoreLast(volumes, 20) : null;

  // Volatility regime: current 20-bar realised vol vs its median over history.
  const volNow = realizedVol(closes, 20);
  const volHist = [];
  for (let i = 40; i < closes.length; i += 5) volHist.push(realizedVol(closes, 20, i));
  volHist.sort((a, b) => a - b);
  const volMedian = volHist.length ? volHist[Math.floor(volHist.length / 2)] : volNow;
  const volRatio = volMedian ? volNow / volMedian : 1;
  const volRegime = volRatio > 1.8 ? 'HIGH' : volRatio < 0.6 ? 'LOW' : 'NORMAL';

  // EMA crossover in the last 3 bars?
  let crossover = null;
  for (let i = closes.length - 3; i < closes.length; i++) {
    const before = ema20s[i - 1] - ema50s[i - 1];
    const after = ema20s[i] - ema50s[i];
    if (before <= 0 && after > 0) crossover = 'BULLISH';
    if (before >= 0 && after < 0) crossover = 'BEARISH';
  }

  // ── components ──
  const t1 = clamp((ema20 - ema50) / (atr14 * 1.5));
  const t2 = ema200 !== null ? clamp((px - ema200) / (atr14 * 3)) : null;
  const trend = t2 === null ? t1 : 0.6 * t1 + 0.4 * t2;

  const histSlope = histPrev !== null ? hist - histPrev : 0;
  const macdC = clamp(clamp(hist / (atr14 * 0.25)) * 0.7 + clamp(histSlope / (atr14 * 0.05)) * 0.3);

  // Overbought/oversold is a weak reversal cue inside a strong trend in the
  // same direction, so the penalty is softened there.
  let rsiC;
  if (rsi14 >= 70) rsiC = -clamp((rsi14 - 70) / 20, 0, 1) * (trend > 0.5 ? 0.35 : 1);
  else if (rsi14 <= 30) rsiC = clamp((30 - rsi14) / 20, 0, 1) * (trend < -0.5 ? 0.35 : 1);
  else rsiC = (rsi14 - 50) / 40;

  const atrPct = atr14 / px;
  let momentum = clamp(roc10 / (atrPct * 3));
  if (volumeZ !== null) momentum = clamp(momentum * (volumeZ > 1 ? 1.3 : volumeZ < -1 ? 0.7 : 1));

  const bandHalf = (bbUpper - bbLower) / 2 || atr14;
  const b = (px - bbMid) / bandHalf; // −1 at lower band, +1 at upper
  const bollC = Math.abs(b) > 0.9 ? -Math.sign(b) * clamp((Math.abs(b) - 0.9) * 5, 0, 1) * 0.8 : b * 0.3;

  const components = { trend, macd: macdC, rsi: rsiC, momentum, bollinger: bollC };
  const score = clamp(Object.entries(WEIGHTS).reduce((s, [k, w]) => s + w * components[k], 0));

  // ── direction & confidence ──
  const direction = score >= DIRECTION_THRESHOLD ? 'BUY' : score <= -DIRECTION_THRESHOLD ? 'SELL' : 'HOLD';
  let confidence;
  if (direction === 'HOLD') {
    confidence = 100 * (0.3 + 0.5 * (1 - Math.abs(score) / DIRECTION_THRESHOLD));
  } else {
    const sign = Math.sign(score);
    const agreement = Object.entries(WEIGHTS).reduce(
      (s, [k, w]) => s + (Math.sign(components[k]) === sign ? w : 0),
      0
    );
    confidence = 100 * (0.25 + 0.55 * Math.min(1, Math.abs(score) / 0.6) + 0.2 * agreement);
    if (volRegime === 'HIGH') confidence *= 0.85;
  }
  confidence = Math.round(clamp(confidence, 5, 95));

  // ── levels ──
  const lookback = (arr, n) => arr.slice(-n);
  const swingLow = Math.min(...lookback(lows, 20));
  const swingHigh = Math.max(...lookback(highs, 20));
  const hi50 = Math.max(...lookback(highs, 50));
  const lo50 = Math.min(...lookback(lows, 50));
  const r = (x) => roundToTick(x, asset.tickSize, dp);

  let levels = { entryLow: null, entryHigh: null, stopLoss: null, takeProfit1: null, takeProfit2: null, riskReward: null };
  if (direction === 'BUY') {
    const sl = Math.max(px - 3 * atr14, Math.min(px - 1.5 * atr14, swingLow - 0.2 * atr14));
    const risk = px - sl;
    // Sanity cap: never target more than +100% on a long.
    const tp2 = Math.min(px * 2, px + 4 * risk, Math.max(px + 2.5 * risk, hi50));
    levels = {
      entryLow: r(px - 0.3 * atr14),
      entryHigh: r(px + 0.1 * atr14),
      stopLoss: r(sl),
      takeProfit1: r(Math.min(px + 1.5 * risk, tp2)),
      takeProfit2: r(tp2),
      riskReward: Number(((tp2 - px) / risk).toFixed(2)),
    };
  } else if (direction === 'SELL') {
    const sl = Math.min(px + 3 * atr14, Math.max(px + 1.5 * atr14, swingHigh + 0.2 * atr14));
    const risk = sl - px;
    // Sanity cap: never target below half the current price on a short.
    const tp2 = Math.max(px * 0.5, px - 4 * risk, Math.min(px - 2.5 * risk, lo50));
    levels = {
      entryLow: r(px - 0.1 * atr14),
      entryHigh: r(px + 0.3 * atr14),
      stopLoss: r(sl),
      takeProfit1: r(Math.max(px - 1.5 * risk, tp2)),
      takeProfit2: r(tp2),
      riskReward: Number(((px - tp2) / risk).toFixed(2)),
    };
  }

  const round = (x, d = 4) => (x === null || x === undefined ? null : Number(x.toFixed(d)));
  const indicators = {
    price: r(px),
    rsi14: round(rsi14, 2),
    macd: {
      line: round(last(m.line), dp + 2),
      signal: round(last(m.signal), dp + 2),
      histogram: round(hist, dp + 2),
      histogramSlope: round(histSlope, dp + 2),
    },
    ema: { ema20: r(ema20), ema50: r(ema50), ema200: ema200 === null ? null : r(ema200), crossover },
    atr14: round(atr14, dp + 2),
    atrPct: round(atrPct * 100, 3),
    bollinger: { upper: r(bbUpper), mid: r(bbMid), lower: r(bbLower), position: round(b, 3) },
    roc10Pct: round(roc10 * 100, 3),
    volumeZ: round(volumeZ, 2),
    volatility: { regime: volRegime, ratioToMedian: round(volRatio, 2) },
    swing: { low20: r(swingLow), high20: r(swingHigh) },
    components: Object.fromEntries(Object.entries(components).map(([k, v]) => [k, round(v, 3)])),
    weights: WEIGHTS,
  };

  return {
    direction,
    confidence,
    score: Number(score.toFixed(3)),
    priceAtSignal: r(px),
    ...levels,
    indicators,
    rationale: buildRationale({ direction, score, indicators, levels, asset, dp }),
  };
}

function buildRationale({ direction, score, indicators: ind, levels, asset, dp }) {
  const f = (x) => fmt(x, dp);
  const parts = [];

  const trendTxt =
    ind.ema.ema20 > ind.ema.ema50 ? 'EMA20 is above EMA50 (uptrend)' : 'EMA20 is below EMA50 (downtrend)';
  const e200 =
    ind.ema.ema200 === null ? '' : ind.price > ind.ema.ema200 ? ', price above EMA200' : ', price below EMA200';
  const cross = ind.ema.crossover ? ` with a fresh ${ind.ema.crossover.toLowerCase()} crossover` : '';
  const growing = Math.sign(ind.macd.histogramSlope) === Math.sign(ind.macd.histogram);
  const macdTxt = `MACD histogram ${ind.macd.histogram >= 0 ? 'positive' : 'negative'} and ${
    growing ? 'strengthening' : 'fading'
  }`;
  const rsiTxt =
    ind.rsi14 >= 70
      ? `RSI ${ind.rsi14} is overbought`
      : ind.rsi14 <= 30
        ? `RSI ${ind.rsi14} is oversold`
        : `RSI ${ind.rsi14} (${ind.rsi14 >= 50 ? 'bullish' : 'bearish'} momentum zone)`;
  const volTxt =
    ind.volumeZ === null
      ? ''
      : ind.volumeZ > 1
        ? `volume ${ind.volumeZ}σ above average confirms the move`
        : ind.volumeZ < -1
          ? 'volume is below average, so conviction is lower'
          : '';

  const lead =
    direction === 'BUY' ? 'Bullish setup' : direction === 'SELL' ? 'Bearish setup' : 'No clear edge';
  parts.push(`${lead} on ${asset.symbol} (score ${score.toFixed(2)}): ${trendTxt}${e200}${cross}; ${macdTxt}; ${rsiTxt}.`);
  if (volTxt) parts.push(`${volTxt[0].toUpperCase()}${volTxt.slice(1)}.`);
  if (ind.volatility.regime !== 'NORMAL') {
    parts.push(
      ind.volatility.regime === 'HIGH'
        ? `Volatility is elevated (${ind.volatility.ratioToMedian}× normal), so confidence is reduced and stops are wider.`
        : 'Volatility is unusually low; a breakout could come in either direction.'
    );
  }
  if (direction === 'BUY' || direction === 'SELL') {
    parts.push(
      `Plan: ${direction === 'BUY' ? 'buy' : 'sell'} ${f(levels.entryLow)}–${f(levels.entryHigh)}, ` +
        `stop ${f(levels.stopLoss)}, targets ${f(levels.takeProfit1)} / ${f(levels.takeProfit2)} ` +
        `(up to ${levels.riskReward}R).`
    );
  } else {
    parts.push('Indicators disagree or are weak; waiting for a clearer trend or momentum signal is suggested.');
  }
  return parts.join(' ');
}
