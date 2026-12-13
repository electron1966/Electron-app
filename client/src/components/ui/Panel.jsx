/** Bordered surface with an optional header row (title + actions). */
export function Panel({ title, actions, className = '', bodyClassName = '', children }) {
  return (
    <section className={`flex min-h-0 min-w-0 flex-col rounded-lg border border-line bg-panel ${className}`}>
      {(title || actions) && (
        <header className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-1.5">
          {typeof title === 'string' ? <h2 className="text-sm font-semibold tracking-wide">{title}</h2> : title}
          {actions && <div className="flex items-center gap-1.5">{actions}</div>}
        </header>
      )}
      <div className={`min-h-0 grow ${bodyClassName}`}>{children}</div>
    </section>
  );
}
