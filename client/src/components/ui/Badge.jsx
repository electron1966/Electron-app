const TONES = {
  up: 'bg-up/15 text-up',
  down: 'bg-down/15 text-down',
  muted: 'bg-panel-2 text-muted',
  accent: 'bg-accent/15 text-accent',
  warn: 'bg-warn/15 text-warn',
};
export function Badge({ tone = 'muted', children, className = '' }) {
  return <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${TONES[tone]} ${className}`}>{children}</span>;
}

export const sideTone = (side) => (side === 'BUY' || side === 'LONG' ? 'up' : side === 'SELL' || side === 'SHORT' ? 'down' : 'muted');
export const statusTone = (s) =>
  ({ FILLED: 'up', OPEN: 'accent', ACTIVE: 'accent', HIT_TP: 'up', CANCELLED: 'muted', EXPIRED: 'muted', REJECTED: 'down', HIT_SL: 'down', CLOSED: 'muted' })[s] ?? 'muted';
