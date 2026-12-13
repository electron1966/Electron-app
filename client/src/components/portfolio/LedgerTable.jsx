import { money, tone, dateTime } from '../../utils/format.js';
import { DataTable } from '../ui/DataTable.jsx';
import { Badge } from '../ui/Badge.jsx';
import { EmptyState } from '../ui/States.jsx';

const TYPE_TONE = { DEPOSIT: 'up', REALIZED_PNL: 'accent', FEE: 'muted', RESERVE: 'warn', RELEASE: 'warn', ADJUSTMENT: 'down' };
const RESERVE_TYPES = new Set(['RESERVE', 'RELEASE']);

/** Wallet ledger. RESERVE / RELEASE change `reserved`; everything else changes the balance. */
export function LedgerTable({ list }) {
  const columns = [
    { key: 'time', header: 'Time', render: (r) => <span className="text-muted">{dateTime(r.createdAt)}</span> },
    { key: 'type', header: 'Type', render: (r) => <Badge tone={TYPE_TONE[r.type] ?? 'muted'}>{r.type.replace('_', ' ')}</Badge> },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      render: (r) => <span className={RESERVE_TYPES.has(r.type) ? 'text-muted' : tone(r.amount)}>{money(r.amount, { sign: true })}</span>,
    },
    { key: 'bal', header: 'Balance after', align: 'right', render: (r) => money(r.balanceAfter) },
    { key: 'res', header: 'Reserved after', align: 'right', render: (r) => money(r.reservedAfter) },
    { key: 'ref', header: 'Reference', render: (r) => <span className="text-muted">{r.referenceType ? `${r.referenceType.toLowerCase()} #${r.referenceId}` : '—'}</span> },
    { key: 'note', header: 'Note', render: (r) => <span className="text-muted">{r.note ?? ''}</span> },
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
      empty={<EmptyState title="No ledger entries" />}
    />
  );
}
