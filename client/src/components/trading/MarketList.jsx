import { useEffect, useRef, useState } from 'react';
import { Star } from 'lucide-react';
import { useQuote } from '../../hooks/useMarket.js';
import { useAssets } from '../../context/AssetsContext.jsx';
import { price, pct, tone } from '../../utils/format.js';
import { Tabs } from '../ui/Tabs.jsx';
import { Spinner, ErrorState, EmptyState } from '../ui/States.jsx';

function Row({ asset, selected, starred, onSelect, onToggleStar }) {
  const q = useQuote(asset.symbol);
  const prev = useRef(q?.price);
  const [flash, setFlash] = useState({ cls: '', n: 0 });
  useEffect(() => {
    if (q?.price === undefined) return;
    if (prev.current !== undefined && q.price !== prev.current) {
      const cls = q.price > prev.current ? 'flash-up' : 'flash-down';
      setFlash((f) => ({ cls, n: f.n + 1 }));
    }
    prev.current = q.price;
  }, [q?.price]);
  return (
    <li>
      <div
        className={`group flex cursor-pointer items-center gap-2 px-3 py-2 text-xs ${selected ? 'bg-panel-2' : 'hover:bg-panel-2/50'}`}
        onClick={() => onSelect(asset.symbol)}
        role="button"
        tabIndex={0}
        aria-current={selected}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onSelect(asset.symbol)}
      >
        <button
          onClick={(e) => {
            e.stopPropagation();
            onToggleStar(asset.symbol);
          }}
          aria-label={starred ? `Remove ${asset.symbol} from watchlist` : `Add ${asset.symbol} to watchlist`}
          className={starred ? 'text-warn' : 'text-muted/50 hover:text-muted'}
        >
          <Star size={13} fill={starred ? 'currentColor' : 'none'} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="font-medium">{asset.symbol}</div>
          <div className="truncate text-[10px] text-muted">{asset.displayName}</div>
        </div>
        <div className="text-right">
          <div key={flash.n} className={`num rounded px-1 ${flash.cls}`}>{price(q?.price, asset.pricePrecision)}</div>
          <div className={`num text-[10px] ${tone(q?.changePct24h)}`}>{pct(q?.changePct24h)}</div>
        </div>
      </div>
    </li>
  );
}

/** Markets / watchlist sidebar. */
export function MarketList({ selected, onSelect, watchlist, onToggleStar }) {
  const { assets, loading, error } = useAssets();
  const [tab, setTab] = useState('all');
  const list = tab === 'watch' ? assets.filter((a) => watchlist.includes(a.symbol)) : assets;
  const groups = [
    ['Crypto (spot)', list.filter((a) => a.assetType === 'CRYPTO')],
    ['Forex (leveraged)', list.filter((a) => a.assetType === 'FOREX')],
  ].filter(([, items]) => items.length);

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-line p-2">
        <Tabs
          tabs={[
            { id: 'all', label: 'All markets' },
            { id: 'watch', label: 'Watchlist', count: watchlist.length },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && !assets.length ? (
          <Spinner />
        ) : error && !assets.length ? (
          <ErrorState error={error} />
        ) : !list.length ? (
          <EmptyState title="Your watchlist is empty" hint="Star a market to pin it here." icon={Star} />
        ) : (
          groups.map(([label, items]) => (
            <div key={label}>
              <h3 className="px-3 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted">{label}</h3>
              <ul>
                {items.map((a) => (
                  <Row key={a.symbol} asset={a} selected={a.symbol === selected} starred={watchlist.includes(a.symbol)} onSelect={onSelect} onToggleStar={onToggleStar} />
                ))}
              </ul>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
