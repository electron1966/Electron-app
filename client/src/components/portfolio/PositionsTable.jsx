import { useState } from 'react';
import { Pencil, X } from 'lucide-react';
import { useQuotes } from '../../hooks/useMarket.js';
import { useAssets } from '../../context/AssetsContext.jsx';
import { quoteToUsd, unrealizedPnl, markPrice } from '../../utils/orderMath.js';
import { money, price, qty, pct, tone, dateTime } from '../../utils/format.js';
import { DataTable } from '../ui/DataTable.jsx';
import { Badge, sideTone } from '../ui/Badge.jsx';
import { EmptyState } from '../ui/States.jsx';
import { ProtectionModal } from './ProtectionModal.jsx';
import { ClosePositionModal } from './ClosePositionModal.jsx';

/** Open positions with live mark price and P&L (recomputed on every tick). */
export function PositionsTable({ list, onSelectSymbol, onChanged }) {
  const quotes = useQuotes();
  const { getAsset } = useAssets();
  const [editing, setEditing] = useState(null);
  const [closing, setClosing] = useState(null);

  const rows = list.items.map((p) => {
    const asset = getAsset(p.symbol);
    const q = quotes[p.symbol];
    const q2u = asset ? quoteToUsd(asset, quotes) : null;
    const upnl = q && q2u ? unrealizedPnl(p, q, q2u) : p.unrealizedPnl;
    return { ...p, asset, mark: q ? markPrice(p.side, q) : p.markPrice, upnl, upnlPct: p.marginUsed > 0 && upnl !== null ? (upnl / p.marginUsed) * 100 : null };
  });
  const pp = (r) => r.asset?.pricePrecision ?? 2;

  const columns = [
    {
      key: 'symbol',
      header: 'Market',
      render: (r) => (
        <button type="button" className="font-medium hover:text-accent" onClick={() => onSelectSymbol?.(r.symbol)}>
          {r.symbol}
        </button>
      ),
    },
    { key: 'side', header: 'Side', render: (r) => <Badge tone={sideTone(r.side)}>{r.side}</Badge> },
    { key: 'qty', header: 'Size', align: 'right', render: (r) => qty(r.quantity) },
    { key: 'entry', header: 'Entry', align: 'right', render: (r) => price(r.avgEntryPrice, pp(r)) },
    { key: 'mark', header: 'Mark', align: 'right', render: (r) => price(r.mark, pp(r)) },
    { key: 'lev', header: 'Lev.', align: 'right', render: (r) => `${Number(r.leverage).toFixed(r.leverage % 1 ? 1 : 0)}×` },
    { key: 'margin', header: 'Margin', align: 'right', render: (r) => money(r.marginUsed) },
    {
      key: 'pnl',
      header: 'Unrealised P&L',
      align: 'right',
      render: (r) => (
        <span className={tone(r.upnl)}>
          {money(r.upnl, { sign: true })} <span className="text-[10px]">({pct(r.upnlPct)})</span>
        </span>
      ),
    },
    {
      key: 'sltp',
      header: 'SL / TP',
      align: 'right',
      render: (r) => (
        <button type="button" onClick={() => setEditing(r)} className="inline-flex items-center gap-1 hover:text-accent" aria-label={`Edit stop-loss and take-profit for ${r.symbol}`}>
          <span className="text-down">{r.stopLoss ? price(r.stopLoss, pp(r)) : '—'}</span>/<span className="text-up">{r.takeProfit ? price(r.takeProfit, pp(r)) : '—'}</span>
          <Pencil size={11} className="text-muted" />
        </button>
      ),
    },
    { key: 'opened', header: 'Opened', render: (r) => <span className="text-muted">{dateTime(r.openedAt)}</span> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (r) => (
        <button type="button" onClick={() => setClosing(r)} className="inline-flex items-center gap-1 rounded border border-line px-2 py-0.5 hover:border-down hover:text-down">
          <X size={11} /> Close
        </button>
      ),
    },
  ];

  return (
    <>
      <DataTable
        columns={columns}
        rows={rows}
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        hasMore={list.hasMore}
        onLoadMore={list.loadMore}
        loadingMore={list.loadingMore}
        empty={<EmptyState title="No open positions" hint="Place an order from the ticket to open one." />}
      />
      {editing && <ProtectionModal position={editing} onClose={() => setEditing(null)} onSaved={onChanged} />}
      {closing && <ClosePositionModal position={closing} onClose={() => setClosing(null)} onClosed={onChanged} />}
    </>
  );
}
