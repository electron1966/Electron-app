import { AlertTriangle, Inbox, RotateCw } from 'lucide-react';

export function Spinner({ label = 'Loading…', className = '' }) {
  return (
    <div className={`flex items-center justify-center gap-2 p-6 text-sm text-muted ${className}`} role="status">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-accent border-t-transparent" aria-hidden />
      {label}
    </div>
  );
}

export function EmptyState({ title, hint, icon: Icon = Inbox, className = '' }) {
  return (
    <div className={`flex flex-col items-center justify-center gap-1.5 p-6 text-center ${className}`}>
      <Icon size={22} className="text-muted" aria-hidden />
      <p className="text-sm font-medium">{title}</p>
      {hint && <p className="max-w-xs text-xs text-muted">{hint}</p>}
    </div>
  );
}

export function ErrorState({ error, onRetry, className = '' }) {
  return (
    <div className={`flex flex-col items-center justify-center gap-2 p-6 text-center ${className}`} role="alert">
      <AlertTriangle size={22} className="text-warn" aria-hidden />
      <p className="text-sm font-medium">Couldn't load this</p>
      <p className="max-w-xs text-xs text-muted">{error?.message ?? 'Something went wrong.'}</p>
      {onRetry && (
        <button type="button" onClick={() => onRetry()} className="mt-1 inline-flex items-center gap-1 text-xs text-accent hover:underline">
          <RotateCw size={12} /> Try again
        </button>
      )}
    </div>
  );
}

/** Loading → error → empty → content, in that order. */
export function AsyncBlock({ state, isEmpty, empty, loadingLabel, children }) {
  if (state.loading && state.data === undefined) return <Spinner label={loadingLabel} />;
  if (state.error && state.data === undefined) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (isEmpty?.(state.data)) return empty;
  return children(state.data);
}
