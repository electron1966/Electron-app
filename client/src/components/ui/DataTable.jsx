import { Spinner, EmptyState, ErrorState } from './States.jsx';

/**
 * The one table component every list uses.
 * columns: [{ key, header, render(row), align: 'right'|'left', className }]
 * state:   { items, loading, error, hasMore, loadMore, loadingMore, reload } (see usePaged)
 */
export function DataTable({ columns, rows, loading, error, onRetry, empty, rowKey = (r) => r.id, hasMore, onLoadMore, loadingMore, dense = true }) {
  if (loading && !rows?.length) return <Spinner />;
  if (error && !rows?.length) return <ErrorState error={error} onRetry={onRetry} />;
  if (!rows?.length) return empty ?? <EmptyState title="Nothing here yet" />;
  const cell = dense ? 'px-3 py-1.5' : 'px-3 py-2.5';
  return (
    <div className="min-w-0 overflow-x-auto">
      <table className="w-full text-xs">
        <thead className="sticky top-0 z-10 bg-panel">
          <tr className="border-b border-line text-muted">
            {columns.map((c) => (
              <th key={c.key} scope="col" className={`${cell} font-medium whitespace-nowrap ${c.align === 'right' ? 'text-right' : 'text-left'}`}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)} className="border-b border-line/50 hover:bg-panel-2/50">
              {columns.map((c) => (
                <td key={c.key} className={`${cell} num whitespace-nowrap ${c.align === 'right' ? 'text-right' : 'text-left'} ${c.className ?? ''}`}>
                  {c.render ? c.render(r) : r[c.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {error && rows?.length > 0 && <p className="px-3 py-2 text-xs text-warn">Refresh failed: {error.message}</p>}
      {hasMore && (
        <div className="flex justify-center p-2">
          <button type="button" onClick={onLoadMore} disabled={loadingMore} className="text-xs text-accent hover:underline disabled:opacity-50">
            {loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
    </div>
  );
}
