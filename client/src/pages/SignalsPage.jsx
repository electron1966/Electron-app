import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sparkles } from 'lucide-react';
import { signalsApi, toUrlSymbol } from '../api/endpoints.js';
import { usePaged } from '../hooks/usePaged.js';
import { useAssets } from '../context/AssetsContext.jsx';
import { Panel } from '../components/ui/Panel.jsx';
import { Spinner, ErrorState, EmptyState } from '../components/ui/States.jsx';
import { SignalCard } from '../components/signals/SignalCard.jsx';

function Select({ label, value, onChange, options }) {
  return (
    <label className="flex items-center gap-1.5 text-xs text-muted">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="rounded-md border border-line bg-bg px-2 py-1 text-xs text-text">
        {options.map((o) => (
          <option key={o} value={o}>
            {o || 'All'}
          </option>
        ))}
      </select>
    </label>
  );
}

export function SignalsPage() {
  const { assets, getAsset } = useAssets();
  const navigate = useNavigate();
  const [symbol, setSymbol] = useState('');
  const [timeframe, setTimeframe] = useState('');
  const [direction, setDirection] = useState('');
  const [status, setStatus] = useState('');

  const list = usePaged(
    (p) =>
      signalsApi.list({
        limit: p.limit,
        cursor: p.cursor,
        symbol: symbol || undefined,
        timeframe: timeframe || undefined,
        direction: direction || undefined,
        status: status || undefined,
      }),
    [symbol, timeframe, direction, status],
    { limit: 24 }
  );

  const use = (s) => navigate(`/?symbol=${toUrlSymbol(s.symbol)}`, { state: { prefillSignal: s } });

  return (
    <div className="mx-auto max-w-7xl p-3">
      <Panel
        title="AI signal history"
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <Select label="Market" value={symbol} onChange={setSymbol} options={['', ...assets.map((a) => a.symbol)]} />
            <Select label="Timeframe" value={timeframe} onChange={setTimeframe} options={['', '1m', '5m', '1h', '1D']} />
            <Select label="Direction" value={direction} onChange={setDirection} options={['', 'BUY', 'SELL', 'HOLD']} />
            <Select label="Status" value={status} onChange={setStatus} options={['', 'ACTIVE', 'HIT_TP', 'HIT_SL', 'EXPIRED']} />
          </div>
        }
        bodyClassName="p-3"
      >
        {list.loading && !list.items.length ? (
          <Spinner />
        ) : list.error && !list.items.length ? (
          <ErrorState error={list.error} onRetry={list.reload} />
        ) : !list.items.length ? (
          <EmptyState title="No signals match" hint="Generate one from the terminal's AI signal panel." icon={Sparkles} />
        ) : (
          <>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {list.items.map((s) => (
                <SignalCard key={s.id} signal={s} asset={getAsset(s.symbol)} onUse={use} compact />
              ))}
            </div>
            {list.hasMore && (
              <div className="mt-3 flex justify-center">
                <button type="button" onClick={list.loadMore} disabled={list.loadingMore} className="text-xs text-accent hover:underline disabled:opacity-50">
                  {list.loadingMore ? 'Loading…' : 'Load more'}
                </button>
              </div>
            )}
          </>
        )}
      </Panel>
    </div>
  );
}
