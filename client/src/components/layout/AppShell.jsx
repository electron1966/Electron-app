import { NavLink, Outlet } from 'react-router-dom';
import { Activity, LogOut, Wallet } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { useSocketStatus } from '../../hooks/useMarket.js';
import { useSummary } from '../../hooks/usePortfolio.js';
import { money, tone } from '../../utils/format.js';
import { DisclaimerBar } from './Disclaimer.jsx';

const NAV = [
  { to: '/', label: 'Terminal', end: true },
  { to: '/portfolio', label: 'Portfolio' },
  { to: '/history', label: 'History' },
  { to: '/signals', label: 'Signals' },
];

function ConnectionDot() {
  const status = useSocketStatus();
  const map = {
    open: ['bg-up', 'Live'],
    connecting: ['bg-warn animate-pulse', 'Connecting'],
    closed: ['bg-down', 'Offline'],
  };
  const [cls, label] = map[status] ?? map.closed;
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted" title={`Market feed: ${label}`}>
      <span className={`h-2 w-2 rounded-full ${cls}`} aria-hidden />
      <span className="hidden sm:inline">{label}</span>
    </span>
  );
}

function EquityChip() {
  const { data } = useSummary();
  if (!data) return null;
  return (
    <div className="hidden items-center gap-3 rounded-md border border-line px-2.5 py-1 text-xs md:flex">
      <Wallet size={14} className="text-muted" aria-hidden />
      <span>
        <span className="text-muted">Equity </span>
        <span className="num font-semibold">{money(data.equity)}</span>
      </span>
      <span className={`num ${tone(data.unrealizedPnl)}`}>{money(data.unrealizedPnl, { sign: true })}</span>
      <span>
        <span className="text-muted">Free </span>
        <span className="num">{money(data.freeMargin)}</span>
      </span>
    </div>
  );
}

export function AppShell() {
  const { user, logout } = useAuth();
  return (
    <div className="flex h-full flex-col">
      <DisclaimerBar />
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-panel px-2 sm:gap-4 sm:px-4">
        <div className="flex items-center gap-2 font-semibold">
          <Activity size={18} className="text-accent" aria-hidden />
          <span className="hidden sm:inline">
            TradeSignal <span className="text-accent">AI</span>
          </span>
        </div>
        <nav className="flex min-w-0 items-center gap-0.5 overflow-x-auto sm:gap-1" aria-label="Main">
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) =>
                `shrink-0 rounded-md px-2 py-1.5 text-sm transition-colors sm:px-2.5 ${isActive ? 'bg-panel-2 text-text' : 'text-muted hover:text-text'}`
              }
            >
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-3 sm:gap-4">
          <EquityChip />
          <ConnectionDot />
          <span className="hidden text-xs text-muted lg:inline">{user?.displayName}</span>
          <button type="button" onClick={logout} className="flex items-center gap-1 text-xs text-muted hover:text-text" title="Sign out">
            <LogOut size={14} /> <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </header>
      <main className="min-h-0 flex-1 overflow-auto">
        <Outlet />
      </main>
    </div>
  );
}
