/** Accessible tab strip. tabs: [{ id, label, count? }] */
export function Tabs({ tabs, value, onChange, className = '' }) {
  return (
    <div role="tablist" className={`flex min-w-0 items-center gap-1 overflow-x-auto ${className}`}>
      {tabs.map((t) => {
        const active = t.id === value;
        return (
          <button type="button"
            key={t.id}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(t.id)}
            className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
              active ? 'bg-panel-2 text-text' : 'text-muted hover:text-text'
            }`}
          >
            {t.label}
            {t.count > 0 && <span className="ml-1.5 rounded bg-accent/15 px-1 text-[10px] text-accent">{t.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Two-to-four option toggle (e.g. BUY / SELL, MARKET / LIMIT). */
export function Segmented({ options, value, onChange, className = '', label }) {
  return (
    <div role="radiogroup" aria-label={label} className={`grid auto-cols-fr grid-flow-col gap-1 rounded-md bg-bg p-1 ${className}`}>
      {options.map((o) => (
        <button type="button"
          key={o.value}
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={`rounded px-2 py-1.5 text-xs font-semibold transition-colors ${o.value === value ? o.activeClass ?? 'bg-panel-2 text-text' : 'text-muted hover:text-text'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
