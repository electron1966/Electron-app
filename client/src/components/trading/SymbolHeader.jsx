import { useQuote } from '../../hooks/useMarket.js';
import { price, pct, compact, tone } from '../../utils/format.js';
import { Badge } from '../ui/Badge.jsx';

const Stat = ({ label, children, className = '' }) => (
  <div className="flex flex-col">
    <span className="text-[10px] uppercase tracking-wide text-muted">{label}</span>
    <span className={`num text-xs ${className}`}>{children}</span>
  </div>
);

export function SymbolHeader({ asset }) {
  const q = useQuote(asset.symbol);
  const p = asset.pricePrecision;
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
      <div className="flex items-center gap-2">
        <h1 className="text-base font-semibold">{asset.symbol}</h1>
        <Badge tone={asset.assetType === 'CRYPTO' ? 'accent' : 'warn'}>{asset.assetType === 'CRYPTO' ? 'Spot' : `FX · ${asset.maxLeverage}×`}</Badge>
      </div>
      <span className={`num text-lg font-semibold ${tone(q?.change24h)}`}>{price(q?.price, p)}</span>
      <Stat label="24h" className={tone(q?.changePct24h)}>{pct(q?.changePct24h)}</Stat>
      <Stat label="Bid" className="text-down">{price(q?.bid, p)}</Stat>
      <Stat label="Ask" className="text-up">{price(q?.ask, p)}</Stat>
      <Stat label="Spread">{asset.assetType === 'FOREX' ? `${q?.spreadPips ?? '—'} pips` : price(q?.spread, p)}</Stat>
      <Stat label="24h high">{price(q?.high24h, p)}</Stat>
      <Stat label="24h low">{price(q?.low24h, p)}</Stat>
      <Stat label="24h vol">{compact(q?.volume24h)}</Stat>
      {q?.source && (
        <span className="ml-auto text-[10px] text-muted" title="Data source">
          {q.source === 'SIMULATOR' ? 'Simulated prices' : `Live · ${q.source}`}
        </span>
      )}
    </div>
  );
}
