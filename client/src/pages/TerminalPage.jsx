import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { marketApi, ordersApi, portfolioApi, toUrlSymbol } from '../api/endpoints.js';
import { useAssets } from '../context/AssetsContext.jsx';
import { useAccount } from '../context/AccountContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { useSummary } from '../hooks/usePortfolio.js';
import { usePaged } from '../hooks/usePaged.js';
import { Panel } from '../components/ui/Panel.jsx';
import { Tabs, Segmented } from '../components/ui/Tabs.jsx';
import { Spinner, ErrorState } from '../components/ui/States.jsx';
import { MarketList } from '../components/trading/MarketList.jsx';
import { SymbolHeader } from '../components/trading/SymbolHeader.jsx';
import { OrderTicket } from '../components/trading/OrderTicket.jsx';
import { PriceChart } from '../components/chart/PriceChart.jsx';
import { SignalPanel } from '../components/signals/SignalPanel.jsx';
import { PositionsTable } from '../components/portfolio/PositionsTable.jsx';
import { OrdersTable } from '../components/portfolio/OrdersTable.jsx';
import { TradesTable } from '../components/portfolio/TradesTable.jsx';

const TIMEFRAMES = ['1m', '5m', '1h', '1D'];

/** Account lists for the bottom panel; each refetches on account events. */
function useAccountLists() {
  const { version } = useAccount();
  const positions = usePaged((p) => portfolioApi.positions({ status: 'OPEN', ...p }), [], { limit: 100 });
  const openOrders = usePaged((p) => ordersApi.list({ status: 'OPEN', ...p }), [], { limit: 100 });
  const orders = usePaged((p) => ordersApi.list(p), [], { limit: 50 });
  const trades = usePaged((p) => portfolioApi.trades(p), [], { limit: 50 });
  useEffect(() => {
    if (!version) return;
    positions.refresh();
    openOrders.refresh();
    orders.refresh();
    trades.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);
  return { positions, openOrders, orders, trades };
}

export function TerminalPage() {
  const { assets, loading, error, getAsset } = useAssets();
  const [params, setParams] = useSearchParams();
  const toast = useToast();
  const asset = getAsset(params.get('symbol') ?? 'BTC-USD') ?? assets[0] ?? null;
  const [timeframe, setTimeframe] = useState('1h');
  const [tab, setTab] = useState('positions');
  const [prefill, setPrefill] = useState(null);
  const [signal, setSignal] = useState(null);
  const [showSignalLevels, setShowSignalLevels] = useState(true);
  const [watchlist, setWatchlist] = useState([]);
  const summary = useSummary();
  const lists = useAccountLists();

  useEffect(() => {
    marketApi.watchlist().then(setWatchlist, () => {});
  }, []);

  // "Use in order ticket" from the Signals page arrives as navigation state.
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const s = location.state?.prefillSignal;
    if (!s || !assets.length) return;
    setPrefill({ ...s, nonce: Date.now() });
    navigate(location.pathname + location.search, { replace: true, state: null });
  }, [location.state, assets.length, navigate, location.pathname, location.search]);

  const select = useCallback((symbol) => setParams({ symbol: toUrlSymbol(symbol) }), [setParams]);

  const toggleStar = async (symbol) => {
    const starred = watchlist.includes(symbol);
    setWatchlist((w) => (starred ? w.filter((s) => s !== symbol) : [...w, symbol]));
    try {
      await (starred ? marketApi.removeFromWatchlist(symbol) : marketApi.addToWatchlist(symbol));
    } catch (err) {
      setWatchlist((w) => (starred ? [...w, symbol] : w.filter((s) => s !== symbol)));
      toast(`Couldn't update the watchlist: ${err.message}`, 'error');
    }
  };

  const position = asset ? lists.positions.items.find((p) => p.symbol === asset.symbol) ?? null : null;

  const levels = useMemo(() => {
    const out = [];
    if (position) {
      out.push({ price: position.avgEntryPrice, kind: 'entry', label: `${position.side} entry` });
      if (position.stopLoss) out.push({ price: position.stopLoss, kind: 'sl', label: 'SL' });
      if (position.takeProfit) out.push({ price: position.takeProfit, kind: 'tp', label: 'TP' });
    }
    for (const o of lists.openOrders.items) {
      if (o.symbol === asset?.symbol) out.push({ price: o.limitPrice, kind: 'limit', label: `${o.side} limit` });
    }
    if (showSignalLevels && signal && signal.direction !== 'HOLD' && signal.status === 'ACTIVE') {
      out.push({ price: signal.stopLoss, kind: 'signal', label: 'AI SL' });
      out.push({ price: signal.takeProfit1, kind: 'signal', label: 'AI TP1' });
    }
    return out;
  }, [position, lists.openOrders.items, signal, showSignalLevels, asset?.symbol]);

  if (loading && !assets.length) return <Spinner label="Loading markets…" className="h-full" />;
  if (!asset) return <ErrorState error={error ?? { message: 'No markets available' }} className="h-full" />;

  const refreshLists = () => {
    lists.positions.refresh();
    lists.openOrders.refresh();
  };

  return (
    <div className="grid min-h-full grid-cols-1 gap-2 p-2 lg:h-full lg:min-h-0 lg:grid-cols-[220px_minmax(0,1fr)_320px]">
      <Panel className="hidden lg:flex">
        <MarketList selected={asset.symbol} onSelect={select} watchlist={watchlist} onToggleStar={toggleStar} />
      </Panel>

      <div className="flex min-h-0 min-w-0 flex-col gap-2">
        <Panel
          className="h-[460px] lg:h-auto lg:min-h-[360px] lg:flex-1"
          title={<SymbolHeader asset={asset} />}
          bodyClassName="flex flex-col"
        >
          <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
            <select
              className="rounded-md border border-line bg-bg px-2 py-1 text-xs lg:hidden"
              value={asset.symbol}
              onChange={(e) => select(e.target.value)}
              aria-label="Market"
            >
              {assets.map((a) => (
                <option key={a.symbol}>{a.symbol}</option>
              ))}
            </select>
            <Segmented label="Chart timeframe" value={timeframe} onChange={setTimeframe} options={TIMEFRAMES.map((t) => ({ value: t, label: t }))} />
            <label className="ml-auto flex items-center gap-1.5 text-[11px] whitespace-nowrap text-muted">
              <input type="checkbox" checked={showSignalLevels} onChange={(e) => setShowSignalLevels(e.target.checked)} className="accent-violet-400" />
              AI levels
            </label>
          </div>
          <div className="min-h-0 flex-1">
            <PriceChart asset={asset} timeframe={timeframe} levels={levels} />
          </div>
        </Panel>

        <Panel
          className="h-64 shrink-0"
          title={
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                { id: 'positions', label: 'Positions', count: lists.positions.items.length },
                { id: 'open', label: 'Open orders', count: lists.openOrders.items.length },
                { id: 'orders', label: 'Order history' },
                { id: 'trades', label: 'Trades' },
              ]}
            />
          }
          bodyClassName="overflow-y-auto"
        >
          {tab === 'positions' && <PositionsTable list={lists.positions} onSelectSymbol={select} onChanged={refreshLists} />}
          {tab === 'open' && <OrdersTable list={lists.openOrders} openOnly onChanged={refreshLists} />}
          {tab === 'orders' && <OrdersTable list={lists.orders} />}
          {tab === 'trades' && <TradesTable list={lists.trades} />}
        </Panel>
      </div>

      <div className="flex min-h-0 flex-col gap-2 lg:overflow-y-auto">
        <Panel title="Order ticket" className="shrink-0">
          <OrderTicket
            asset={asset}
            position={position}
            summary={summary.data}
            prefill={prefill}
            onClearPrefill={() => setPrefill(null)}
            onPlaced={() => {
              setPrefill(null);
              refreshLists();
            }}
          />
        </Panel>
        <Panel title="AI signal" className="shrink-0">
          <SignalPanel asset={asset} timeframe={timeframe} onSignal={setSignal} onUse={(s) => setPrefill({ ...s, nonce: Date.now() })} />
        </Panel>
      </div>
    </div>
  );
}
