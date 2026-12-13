import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { signalsApi } from '../../api/endpoints.js';
import { useAsync } from '../../hooks/useAsync.js';
import { Segmented } from '../ui/Tabs.jsx';
import { Button } from '../ui/Button.jsx';
import { Spinner, ErrorState, EmptyState } from '../ui/States.jsx';
import { SignalCard } from './SignalCard.jsx';

const TIMEFRAMES = ['5m', '1h', '1D'];

/** AI signal for the selected market: latest one + "generate". */
export function SignalPanel({ asset, timeframe: chartTf, onUse, onSignal }) {
  const [tf, setTf] = useState(TIMEFRAMES.includes(chartTf) ? chartTf : '1h');
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState(null);
  const [fresh, setFresh] = useState(null);

  const latest = useAsync(
    () => signalsApi.list({ symbol: asset.symbol, timeframe: tf, limit: 1 }).then((d) => d.items[0] ?? null),
    [asset.symbol, tf]
  );
  useEffect(() => setFresh(null), [asset.symbol, tf]);
  const signal = fresh ?? latest.data;
  useEffect(() => onSignal?.(signal ?? null), [signal, onSignal]);

  const generate = async () => {
    setGenerating(true);
    setGenError(null);
    try {
      const res = await signalsApi.generate(asset.symbol, tf, Boolean(signal && signal.status === 'ACTIVE'));
      setFresh(res.signal);
    } catch (err) {
      setGenError(err);
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="space-y-3 p-3">
      <div className="flex items-center gap-2">
        <Segmented label="Signal timeframe" value={tf} onChange={setTf} options={TIMEFRAMES.map((t) => ({ value: t, label: t }))} className="flex-1" />
        <Button size="sm" onClick={generate} loading={generating}>
          <Sparkles size={12} /> {signal ? 'Refresh' : 'Generate'}
        </Button>
      </div>
      {genError && (
        <p className="text-xs text-down" role="alert">
          {genError.message}
        </p>
      )}
      {latest.loading && !signal ? (
        <Spinner label="Loading signal…" />
      ) : latest.error && !signal ? (
        <ErrorState error={latest.error} onRetry={latest.reload} />
      ) : !signal ? (
        <EmptyState title={`No ${tf} signal for ${asset.symbol} yet`} hint="Generate one to see the indicator read-out and suggested levels." icon={Sparkles} />
      ) : (
        <SignalCard signal={signal} asset={asset} onUse={onUse} compact />
      )}
      <p className="text-[10px] leading-relaxed text-muted">
        Signals come from technical indicators (and an optional LLM review). They are educational, can be wrong, and are not financial advice.
      </p>
    </div>
  );
}
