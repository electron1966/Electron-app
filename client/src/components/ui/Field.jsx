import { useId } from 'react';

/** Label + input + inline error / hint. Pass input props straight through. */
export function Field({ label, error, hint, suffix, className = '', inputClassName = '', ...input }) {
  const id = useId();
  const describedBy = error ? `${id}-err` : hint ? `${id}-hint` : undefined;
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-xs text-muted">
        {label}
      </label>
      <div className={`flex items-center rounded-md border bg-bg ${error ? 'border-down' : 'border-line focus-within:border-accent'}`}>
        <input
          id={id}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy}
          {...input}
          className={`num h-9 w-full min-w-0 bg-transparent px-2.5 text-sm outline-none placeholder:text-muted/60 ${inputClassName}`}
        />
        {suffix && <span className="shrink-0 pr-2.5 text-xs text-muted">{suffix}</span>}
      </div>
      {error ? (
        <p id={`${id}-err`} className="mt-1 text-xs text-down">{error}</p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1 text-xs text-muted">{hint}</p>
      ) : null}
    </div>
  );
}
