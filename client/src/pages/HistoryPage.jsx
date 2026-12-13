import { useEffect, useState } from 'react';
import { ordersApi, portfolioApi } from '../api/endpoints.js';
import { usePaged } from '../hooks/usePaged.js';
import { useAssets } from '../context/AssetsContext.jsx';
import { useAccount } from '../context/AccountContext.jsx';
import { money, price, qty, tone, dateTime } from '../utils/format.js';
import { Panel } from '../components/ui/Panel.jsx';
import { Tabs } from '../components/ui/Tabs.jsx';
import { DataTable } from '../components/ui/DataTable.jsx';
import { Badge, sideTone } from '../components/ui/Badge.jsx';
import { EmptyState } from '../components/ui/States.jsx';
import { OrdersTable } from '../components/portfolio/OrdersTable.jsx';
import { TradesTable } from '../components/portfolio/TradesTable.jsx';
import { LedgerTable } from '../components/portfolio/LedgerTable.jsx';

const ORDER_STATUSES = ['', 'OPEN', 'FILLED', 'CANCELLED', 'EXPIRED', 'REJECTED'];
const LEDGER_TYPES = ['', 'DEPOSIT', 'REALIZED_PNL', 'FEE', 'RESERVE', 'RELEASE', 'ADJUSTMENT'];

function Select({ label, value, onChange, options }) {
  return (
    <label className="flex items-center gap-1.5 text-xs text-muted">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="rounded-md border border-line bg-bg px-2 py-1 text-xs text-text">
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function ClosedPositionsTable({ list }) {
  const { getAsset } = useAssets();
  const pp = (r) => getAsset(r.symbol)?.pricePrecision ?? 2;
  const columns = [
    { key: 'closed', header: 'Closed', render: (r) => <span className="text-muted">{dateTime(r.closedAt)}</span> },
    { key: 'symbol', header: 'Market', render: (r) => <span className="font-medium">{r.symbol}</span> },
    { key: 'side', header: 'Side', render: (r) => <Badge tone={sideTone(r.side)}>{r.side}</Badge> },
    { key: 'qty', header: 'Last size', align: 'right', render: (r) => qty(r.quantity) },
    { key: 'entry', header: 'Avg entry', align: 'right', render: (r) => price(r.avgEntryPrice, pp(r)) },
    { key: 'pnl', header: 'Realised P&L', align: 'right', render: (r) => <span className={tone(r.realizedPnl)}>{money(r.realizedPnl, { sign: true })}</span> },
    { key: 'fees', header: 'Fees', align: 'right', render: (r) => money(r.feesPaid) },
    { key: 'net', header: 'Net', align: 'right', render: (r) => <span className={tone(r.realizedPnl - r.feesPaid)}>{money(r.realizedPnl - r.feesPaid, { sign: true })}</span> },
    { key: 'opened', header: 'Opened', render: (r) => <span className="text-muted">{dateTime(r.openedAt)}</span> },
  ];
  return (
    <DataTable
      columns={columns}
      rows={list.items}
      loading={list.loading}
      error={list.error}
      onRetry={list.reload}
      hasMore={list.hasMore}
      onLoadMore={list.loadMore}
      loadingMore={list.loadingMore}
      empty={<EmptyState title="No closed positions yet" />}
    />
  );
}

export function HistoryPage() {
  const { assets } = useAssets();
  const { version } = useAccount();
  const [tab, setTab] = useState('orders');
  const [symbol, setSymbol] = useState('');
  const [status, setStatus] = useState('');
  const [txType, setTxType] = useState('');
  const sym = symbol ? symbol.replace('/', '-') : undefined;

  const orders = usePaged((p) => ordersApi.list({ ...p, symbol: sym, status: status || undefined }), [sym, status]);
  const trades = usePaged((p) => portfolioApi.trades({ ...p, symbol: sym }), [sym]);
  const closed = usePaged((p) => portfolioApi.positions({ ...p, status: 'CLOSED', symbol: sym }), [sym]);
  const ledger = usePaged((p) => portfolioApi.transactions({ ...p, type: txType || undefined }), [txType]);

  useEffect(() => {
    if (!version) return;
    [orders, trades, closed, ledger].forEach((l) => l.refresh());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  const symbolOptions = [{ value: '', label: 'All markets' }, ...assets.map((a) => ({ value: a.symbol, label: a.symbol }))];

  return (
    <div className="mx-auto max-w-7xl p-3">
      <Panel
        title={
          <Tabs
            value={tab}
            onChange={setTab}
            tabs={[
              { id: 'orders', label: 'Orders' },
              { id: 'trades', label: 'Trades' },
              { id: 'closed', label: 'Closed positions' },
              { id: 'ledger', label: 'Wallet ledger' },
            ]}
          />
        }
        actions={
          <>
            {tab !== 'ledger' && <Select label="Market" value={symbol} onChange={setSymbol} options={symbolOptions} />}
            {tab === 'orders' && <Select label="Status" value={status} onChange={setStatus} options={ORDER_STATUSES.map((s) => ({ value: s, label: s || 'All' }))} />}
            {tab === 'ledger' && <Select label="Type" value={txType} onChange={setTxType} options={LEDGER_TYPES.map((s) => ({ value: s, label: s ? s.replace('_', ' ') : 'All' }))} />}
          </>
        }
      >
        {tab === 'orders' && <OrdersTable list={orders} />}
        {tab === 'trades' && <TradesTable list={trades} />}
        {tab === 'closed' && <ClosedPositionsTable list={closed} />}
        {tab === 'ledger' && <LedgerTable list={ledger} />}
      </Panel>
    </div>
  );
}
