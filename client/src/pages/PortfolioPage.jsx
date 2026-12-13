import { useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid } from 'recharts';
import { portfolioApi, toUrlSymbol } from '../api/endpoints.js';
import { useSummary } from '../hooks/usePortfolio.js';
import { usePaged } from '../hooks/usePaged.js';
import { useAsync } from '../hooks/useAsync.js';
import { useQuotes } from '../hooks/useMarket.js';
import { useAssets } from '../context/AssetsContext.jsx';
import { useAccount } from '../context/AccountContext.jsx';
import { quoteToUsd } from '../utils/orderMath.js';
import { money, pct, tone } from '../utils/format.js';
import { Panel } from '../components/ui/Panel.jsx';
import { Spinner, ErrorState, EmptyState } from '../components/ui/States.jsx';
import { PositionsTable } from '../components/portfolio/PositionsTable.jsx';

const PALETTE = ['#22d3ee', '#a78bfa', '#f59e0b', '#22c55e', '#f43f5e', '#60a5fa', '#8b96b8'];
const MAX_FILLS_FOR_CHART = 2000;

function Stat({ label, value, sub, valueClass = '' }) {
  return (
    <div className="rounded-lg border border-line bg-panel p-3">
      <p className="text-[11px] text-muted">{label}</p>
      <p className={`num mt-0.5 text-lg font-semibold ${valueClass}`}>{value}</p>
      {sub && <p className="num text-[11px] text-muted">{sub}</p>}
    </div>
  );
}

/** All fills (oldest first) for the cumulative realised P&L curve, capped. */
async function loadAllFills() {
  const all = [];
  let cursor;
  do {
    const page = await portfolioApi.trades({ limit: 200, cursor });
    all.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor && all.length < MAX_FILLS_FOR_CHART);
  return { fills: all.reverse(), truncated: Boolean(cursor) };
}

export function PortfolioPage() {
  const navigate = useNavigate();
  const summary = useSummary();
  const { version } = useAccount();
  const { getAsset } = useAssets();
  const quotes = useQuotes();
  const positions = usePaged((p) => portfolioApi.positions({ status: 'OPEN', ...p }), [], { limit: 200 });
  const fills = useAsync(loadAllFills, []);

  useEffect(() => {
    if (!version) return;
    positions.refresh();
    fills.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  const allocation = useMemo(() => {
    const rows = positions.items.map((p) => {
      const a = getAsset(p.symbol);
      const q = quotes[p.symbol];
      const q2u = a ? quoteToUsd(a, quotes) : null;
      const value = q && q2u ? p.quantity * q.price * q2u : p.valueUsd ?? 0;
      return { name: `${p.symbol} ${p.side === 'SHORT' ? '(short)' : ''}`.trim(), value: Math.round(value * 100) / 100 };
    });
    const cash = Math.max(0, summary.data?.freeMargin ?? 0);
    return cash > 0 ? [...rows, { name: 'Free cash', value: Math.round(cash * 100) / 100 }] : rows;
  }, [positions.items, quotes, getAsset, summary.data?.freeMargin]);

  const pnlCurve = useMemo(() => {
    let cum = 0;
    return (fills.data?.fills ?? [])
      .filter((t) => t.realizedPnl !== 0 || t.fee !== 0)
      .map((t) => {
        cum += t.realizedPnl - t.fee;
        return { time: new Date(t.executedAt).getTime(), pnl: Math.round(cum * 100) / 100 };
      });
  }, [fills.data]);

  const s = summary.data;
  if (summary.loading && !s) return <Spinner label="Loading portfolio…" className="h-full" />;
  if (summary.error && !s) return <ErrorState error={summary.error} onRetry={summary.reload} className="h-full" />;

  return (
    <div className="mx-auto max-w-7xl space-y-3 p-3">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-8">
        <Stat label="Equity" value={money(s.equity)} sub={`Balance ${money(s.balance)}`} />
        <Stat label="Unrealised P&L" value={money(s.unrealizedPnl, { sign: true })} valueClass={tone(s.unrealizedPnl)} />
        <Stat label="Realised P&L" value={money(s.realizedPnl, { sign: true })} valueClass={tone(s.realizedPnl)} sub={`${s.tradeCount} fills`} />
        <Stat label="Fees paid" value={money(s.feesPaid)} sub={`${s.feeBps / 100}% per fill`} />
        <Stat label="Total return" value={pct(s.totalReturnPct)} valueClass={tone(s.totalReturn)} sub={money(s.totalReturn, { sign: true })} />
        <Stat label="Free margin" value={money(s.freeMargin)} sub={`Reserved ${money(s.reserved)}`} />
        <Stat
          label="Margin level"
          value={s.marginLevelPct === null ? '—' : `${s.marginLevelPct.toFixed(0)}%`}
          valueClass={s.marginLevelPct !== null && s.marginLevelPct < s.stopOutLevelPct * 2 ? 'text-warn' : ''}
          sub={`Stop-out below ${s.stopOutLevelPct}%`}
        />
        <Stat label="Open" value={`${s.openPositions} pos · ${s.openOrders} ord`} sub={`Orders reserve ${money(s.ordersReserved)}`} />
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel title="Cumulative realised P&L (after fees)" bodyClassName="h-64 p-2">
          {fills.loading && !fills.data ? (
            <Spinner />
          ) : fills.error && !fills.data ? (
            <ErrorState error={fills.error} onRetry={fills.reload} />
          ) : pnlCurve.length < 2 ? (
            <EmptyState title="Not enough closed trades yet" hint="Close a position to start the P&L curve." />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={pnlCurve} margin={{ left: 8, right: 8, top: 8, bottom: 0 }}>
                <defs>
                  <linearGradient id="pnlFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#22d3ee" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="#22d3ee" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#1b2547" vertical={false} />
                <XAxis dataKey="time" type="number" domain={['dataMin', 'dataMax']} scale="time" tickFormatter={(t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} stroke="#8b96b8" fontSize={10} />
                <YAxis tickFormatter={(v) => money(v, { dp: 0 })} stroke="#8b96b8" fontSize={10} width={70} />
                <Tooltip
                  contentStyle={{ background: '#172042', border: '1px solid #243056', fontSize: 12 }}
                  labelFormatter={(t) => new Date(t).toLocaleString()}
                  formatter={(v) => [money(v, { sign: true }), 'Realised P&L']}
                />
                <Area type="stepAfter" dataKey="pnl" stroke="#22d3ee" fill="url(#pnlFill)" strokeWidth={2} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          )}
          {fills.data?.truncated && <p className="px-2 text-[10px] text-muted">Showing your latest {MAX_FILLS_FOR_CHART} fills.</p>}
        </Panel>

        <Panel title="Allocation (market value)" bodyClassName="h-64 p-2">
          {!allocation.length ? (
            <EmptyState title="Nothing allocated" />
          ) : (
            <div className="flex h-full items-center gap-2">
              <ResponsiveContainer width="55%" height="100%">
                <PieChart>
                  <Pie data={allocation} dataKey="value" nameKey="name" innerRadius="55%" outerRadius="85%" paddingAngle={2} isAnimationActive={false} stroke="none">
                    {allocation.map((a, i) => (
                      <Cell key={a.name} fill={PALETTE[i % PALETTE.length]} />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={{ background: '#172042', border: '1px solid #243056', fontSize: 12 }} itemStyle={{ color: '#e6eaf5' }} formatter={(v) => money(v)} />
                </PieChart>
              </ResponsiveContainer>
              <ul className="min-w-0 flex-1 space-y-1 text-xs">
                {allocation.map((a, i) => (
                  <li key={a.name} className="flex items-center gap-1.5">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: PALETTE[i % PALETTE.length] }} />
                    <span className="truncate">{a.name}</span>
                    <span className="num ml-auto text-muted">{money(a.value, { dp: 0 })}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Panel>
      </div>

      <Panel title="Open positions" bodyClassName="max-h-[420px] overflow-y-auto">
        <PositionsTable list={positions} onSelectSymbol={(sym) => navigate(`/?symbol=${toUrlSymbol(sym)}`)} onChanged={positions.refresh} />
      </Panel>
    </div>
  );
}
