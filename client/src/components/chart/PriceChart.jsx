import { useEffect, useRef, useState } from 'react';
import { createChart, CandlestickSeries, HistogramSeries, LineStyle, CrosshairMode } from 'lightweight-charts';
import { marketApi } from '../../api/endpoints.js';
import { marketSocket } from '../../api/marketSocket.js';
import { Spinner, ErrorState } from '../ui/States.jsx';

const COLORS = { up: '#22c55e', down: '#f43f5e', grid: '#1b2547', text: '#8b96b8', border: '#243056' };
const LEVEL_STYLE = {
  entry: { color: '#22d3ee', lineStyle: LineStyle.Solid },
  sl: { color: '#f43f5e', lineStyle: LineStyle.Dashed },
  tp: { color: '#22c55e', lineStyle: LineStyle.Dashed },
  limit: { color: '#f59e0b', lineStyle: LineStyle.Dotted },
  signal: { color: '#a78bfa', lineStyle: LineStyle.Dotted },
};

const volumeBar = (c) => ({ time: c.time, value: c.volume, color: c.close >= c.open ? 'rgba(34,197,94,0.35)' : 'rgba(244,63,94,0.35)' });

/**
 * Candlestick + volume chart with live updates.
 * levels: [{ price, kind: 'entry'|'sl'|'tp'|'limit'|'signal', label }] drawn as price lines.
 */
export function PriceChart({ asset, timeframe, levels = [] }) {
  const el = useRef(null);
  const chartRef = useRef(null);
  const seriesRef = useRef(null);
  const volumeRef = useRef(null);
  const linesRef = useRef([]);
  const [state, setState] = useState({ loading: true, error: null, attempt: 0 });

  // Create the chart once.
  useEffect(() => {
    const chart = createChart(el.current, {
      autoSize: true,
      layout: { background: { color: 'transparent' }, textColor: COLORS.text, fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: COLORS.grid }, horzLines: { color: COLORS.grid } },
      rightPriceScale: { borderColor: COLORS.border },
      timeScale: { borderColor: COLORS.border, timeVisible: true, secondsVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
    });
    seriesRef.current = chart.addSeries(CandlestickSeries, {
      upColor: COLORS.up,
      downColor: COLORS.down,
      borderVisible: false,
      wickUpColor: COLORS.up,
      wickDownColor: COLORS.down,
    });
    volumeRef.current = chart.addSeries(HistogramSeries, { priceScaleId: '', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    volumeRef.current.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    chartRef.current = chart;
    return () => {
      chart.remove();
      chartRef.current = null;
    };
  }, []);

  // Load history and stream updates when the symbol or timeframe changes.
  useEffect(() => {
    if (!asset) return undefined;
    let cancelled = false;
    let off = () => {};
    seriesRef.current.applyOptions({
      priceFormat: { type: 'price', precision: asset.pricePrecision, minMove: asset.tickSize },
    });
    setState((s) => ({ ...s, loading: true, error: null }));
    marketApi.candles(asset.symbol, timeframe, 500).then(
      (candles) => {
        if (cancelled) return;
        seriesRef.current.setData(candles);
        volumeRef.current.setData(candles.map(volumeBar));
        chartRef.current.timeScale().fitContent();
        setState((s) => ({ ...s, loading: false }));
        off = marketSocket.onCandle(asset.symbol, timeframe, (bar) => {
          try {
            seriesRef.current?.update(bar);
            volumeRef.current?.update(volumeBar(bar));
          } catch {
            /* an out-of-order bar after a reconnect: ignore, the next one catches up */
          }
        });
      },
      (error) => !cancelled && setState((s) => ({ ...s, loading: false, error }))
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [asset, timeframe, state.attempt]);

  // Price lines for position / order / signal levels.
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    linesRef.current.forEach((l) => series.removePriceLine(l));
    linesRef.current = levels
      .filter((l) => Number.isFinite(l.price) && l.price > 0)
      .map((l) => series.createPriceLine({ price: l.price, lineWidth: 1, axisLabelVisible: true, title: l.label, ...LEVEL_STYLE[l.kind] }));
  }, [levels, state.loading]);

  return (
    <div className="relative h-full min-h-0 w-full">
      <div ref={el} className="absolute inset-0" />
      {state.loading && <Spinner label="Loading chart…" className="absolute inset-0 bg-panel/60" />}
      {state.error && (
        <ErrorState
          className="absolute inset-0 bg-panel"
          error={state.error}
          onRetry={() => setState((s) => ({ ...s, attempt: s.attempt + 1 }))}
        />
      )}
    </div>
  );
}
