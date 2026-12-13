import { useState } from 'react';
import { ChevronDown, ChevronUp, Sparkles } from 'lucide-react';
import { price, pct, timeAgo } from '../../utils/format.js';
import { Badge, sideTone, statusTone } from '../ui/Badge.jsx';
import { Button } from '../ui/Button.jsx';

const Level = ({ label, value, precision, base: refPrice, className = '' }) => (
  <div className="flex justify-between gap-2">
    <dt className="text-muted">{label}</dt>
    <dd className={`num ${className}`}>
      {price(value, precision)}
      {refPrice && value ? <span className="ml-1 text-[10px] text-muted">({pct(((value - refPrice) / refPrice) * 100)})</span> : null}
    </dd>
  </div>
);

/** One AI signal: direction, confidence, levels, rationale, and "use in ticket". */
export function SignalCard({ signal: s, asset, onUse, compact = false }) {
  const [open, setOpen] = useState(!compact);
  const p = asset?.pricePrecision ?? 2;
  const ind = s.indicators ?? {};
  const actionable = s.direction !== 'HOLD' && s.status === 'ACTIVE';
  return (
    <article className="space-y-2.5 rounded-lg border border-line bg-bg p-3 text-xs">
      <header className="flex items-center gap-2">
        <Badge tone={sideTone(s.direction)} className="text-xs">{s.direction}</Badge>
        <span className="font-medium">{s.symbol}</span>
        <span className="text-muted">{s.timeframe}</span>
        <Badge tone={statusTone(s.status)}>{s.status.replace('_', ' ')}</Badge>
        <span className="ml-auto text-[10px] text-muted" title={new Date(s.createdAt).toLocaleString()}>
          {timeAgo(s.createdAt)}
        </span>
      </header>

      <div>
        <div className="mb-1 flex justify-between text-[10px] text-muted">
          <span>Confidence</span>
          <span className="num text-text">{s.confidence}%</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-panel-2" role="meter" aria-valuenow={s.confidence} aria-valuemin={0} aria-valuemax={100} aria-label="Confidence">
          <div
            className={`h-full rounded-full ${s.direction === 'BUY' ? 'bg-up' : s.direction === 'SELL' ? 'bg-down' : 'bg-muted'}`}
            style={{ width: `${s.confidence}%` }}
          />
        </div>
      </div>

      {s.direction !== 'HOLD' && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
          <Level label="Entry" value={s.entryLow} precision={p} />
          <Level label="to" value={s.entryHigh} precision={p} />
          <Level label="Stop-loss" value={s.stopLoss} precision={p} base={s.priceAtSignal} className="text-down" />
          <Level label="R:R" value={s.riskReward} precision={2} />
          <Level label="Target 1" value={s.takeProfit1} precision={p} base={s.priceAtSignal} className="text-up" />
          <Level label="Target 2" value={s.takeProfit2} precision={p} base={s.priceAtSignal} className="text-up" />
        </dl>
      )}

      {open && (
        <>
          <p className="leading-relaxed text-text/90">{s.rationale}</p>
          <div className="flex flex-wrap gap-1.5 text-[10px] text-muted">
            {ind.rsi14 !== undefined && <span className="rounded bg-panel-2 px-1.5 py-0.5">RSI {Number(ind.rsi14).toFixed(1)}</span>}
            {ind.macd?.histogram !== undefined && <span className="rounded bg-panel-2 px-1.5 py-0.5">MACD hist {Number(ind.macd.histogram).toPrecision(3)}</span>}
            {ind.volatility?.regime && <span className="rounded bg-panel-2 px-1.5 py-0.5">Volatility {ind.volatility.regime}</span>}
            <span className="rounded bg-panel-2 px-1.5 py-0.5 inline-flex items-center gap-1">
              {s.engine !== 'RULES' && <Sparkles size={10} />} {s.engine === 'RULES' ? 'Rules engine' : 'Rules + LLM review'}
            </span>
            <span className="rounded bg-panel-2 px-1.5 py-0.5">Expires {new Date(s.expiresAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
          </div>
        </>
      )}

      <div className="flex items-center gap-2">
        {onUse && (
          <Button size="sm" variant="ghost" disabled={!actionable} onClick={() => onUse(s)} title={actionable ? '' : 'Only active BUY/SELL signals can prefill the ticket'}>
            <Sparkles size={12} /> Use in order ticket
          </Button>
        )}
        {compact && (
          <button type="button" onClick={() => setOpen((o) => !o)} className="ml-auto inline-flex items-center gap-0.5 text-[11px] text-muted hover:text-text">
            {open ? <ChevronUp size={12} /> : <ChevronDown size={12} />} {open ? 'Less' : 'Why?'}
          </button>
        )}
      </div>
    </article>
  );
}
