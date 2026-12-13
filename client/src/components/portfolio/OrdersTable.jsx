import { useState } from 'react';
import { ordersApi } from '../../api/endpoints.js';
import { useAssets } from '../../context/AssetsContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { useAccount } from '../../context/AccountContext.jsx';
import { money, price, qty, dateTime } from '../../utils/format.js';
import { DataTable } from '../ui/DataTable.jsx';
import { Badge, sideTone, statusTone } from '../ui/Badge.jsx';
import { EmptyState } from '../ui/States.jsx';

const SOURCE_LABEL = { USER: 'You', STOP_LOSS: 'Stop-loss', TAKE_PROFIT: 'Take-profit', SYSTEM: 'Stop-out' };

/** Orders list. `openOnly` shows resting limit orders with a Cancel action. */
export function OrdersTable({ list, openOnly = false, onChanged }) {
  const { getAsset } = useAssets();
  const toast = useToast();
  const { bump } = useAccount();
  const [cancelling, setCancelling] = useState(null);
  const pp = (r) => getAsset(r.symbol)?.pricePrecision ?? 2;

  const cancel = async (o) => {
    setCancelling(o.id);
    try {
      await ordersApi.cancel(o.id);
      bump();
      toast(`Cancelled ${o.side} ${qty(o.quantity)} ${o.symbol} limit`, 'info');
      onChanged?.();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setCancelling(null);
    }
  };

  const columns = [
    { key: 'time', header: 'Time', render: (r) => <span className="text-muted">{dateTime(r.createdAt)}</span> },
    { key: 'symbol', header: 'Market', render: (r) => <span className="font-medium">{r.symbol}</span> },
    { key: 'side', header: 'Side', render: (r) => <Badge tone={sideTone(r.side)}>{r.side}</Badge> },
    { key: 'type', header: 'Type', render: (r) => `${r.type}${r.type === 'LIMIT' ? ` · ${r.timeInForce}` : ''}` },
    { key: 'qty', header: 'Qty', align: 'right', render: (r) => qty(r.quantity) },
    { key: 'limit', header: 'Limit', align: 'right', render: (r) => (r.limitPrice ? price(r.limitPrice, pp(r)) : '—') },
    ...(openOnly
      ? [{ key: 'reserved', header: 'Reserved', align: 'right', render: (r) => money(r.reservedAmount) }]
      : [{ key: 'fill', header: 'Avg fill', align: 'right', render: (r) => (r.avgFillPrice ? price(r.avgFillPrice, pp(r)) : '—') }]),
    { key: 'source', header: 'By', render: (r) => <span className="text-muted">{SOURCE_LABEL[r.source]}{r.signalId ? ` · signal #${r.signalId}` : ''}</span> },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <span title={r.rejectReason ?? ''}>
          <Badge tone={statusTone(r.status)}>{r.status}</Badge>
        </span>
      ),
    },
    ...(openOnly
      ? [
          {
            key: 'actions',
            header: '',
            align: 'right',
            render: (r) => (
              <button type="button"
                onClick={() => cancel(r)}
                disabled={cancelling === r.id}
                className="rounded border border-line px-2 py-0.5 hover:border-down hover:text-down disabled:opacity-50"
              >
                {cancelling === r.id ? 'Cancelling…' : 'Cancel'}
              </button>
            ),
          },
        ]
      : []),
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
      empty={<EmptyState title={openOnly ? 'No open orders' : 'No orders yet'} hint={openOnly ? 'Limit orders that are waiting for their price show up here.' : undefined} />}
    />
  );
}
