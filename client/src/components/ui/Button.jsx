const VARIANTS = {
  primary: 'bg-accent text-bg hover:bg-cyan-300 disabled:bg-accent/40',
  buy: 'bg-up text-white hover:bg-green-400 disabled:bg-up/40',
  sell: 'bg-down text-white hover:bg-rose-400 disabled:bg-down/40',
  ghost: 'bg-transparent text-text hover:bg-panel-2 border border-line disabled:opacity-50',
  danger: 'bg-transparent text-down border border-down/50 hover:bg-down/10 disabled:opacity-50',
};
const SIZES = { sm: 'h-7 px-2.5 text-xs', md: 'h-9 px-3.5 text-sm', lg: 'h-11 px-4 text-base' };

export function Button({ variant = 'primary', size = 'md', className = '', loading = false, children, disabled, ...rest }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition-colors disabled:cursor-not-allowed ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
    >
      {loading && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />}
      {children}
    </button>
  );
}
