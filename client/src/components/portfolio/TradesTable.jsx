import { useAssets } from '../../context/AssetsContext.jsx';
import { money, price, qty, tone, dateTime } from '../../utils/format.js';
import { DataTable } from '../ui/DataTable.jsx';
import { Badge, sideTone } from '../ui/Badge.jsx';
import { EmptyState } from '../ui/States.jsx';

/** Fill history. Notional is in the quote currency; fee and P&L in USD. */
export function TradesTable({ list }) {
  const { getAsset } = useAssets();
  const columns = [
    { key: 'time', header: 'Time', render: (r) => <span className="text-muted">{dateTime(r.executedAt)}</span> },
    { key: 'symbol', header: 'Market', render: (r) => <span className="font-medium">{r.symbol}</span> },
    { key: 'side', header: 'Side', render: (r) => <Badge tone={sideTone(r.side)}>{r.side}</Badge> },
    { key: 'qty', header: 'Qty', align: 'right', render: (r) => qty(r.quantity) },
    { key: 'price', header: 'Price', align: 'right', render: (r) => price(r.price, getAsset(r.symbol)?.pricePrecision ?? 2) },
    {
      key: 'notional',
      header: 'Notional',
      align: 'right',
      render: (r) => {
        const a = getAsset(r.symbol);
        return a?.quoteCurrency === 'USD' ? money(r.notional) : `${qty(r.notional, 0)} ${a?.quoteCurrency ?? ''}`;
      },
    },
    { key: 'fee', header: 'Fee', align: 'right', render: (r) => money(r.fee) },
    { key: 'pnl', header: 'Realised P&L', align: 'right', render: (r) => <span className={tone(r.realizedPnl)}>{r.realizedPnl ? money(r.realizedPnl, { sign: true }) : '—'}</span> },
    { key: 'order', header: 'Order', align: 'right', render: (r) => <span className="text-muted">#{r.orderId}</span> },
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
      empty={<EmptyState title="No trades yet" />}
    />
  );
}
