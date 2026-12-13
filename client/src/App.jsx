import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './context/AuthContext.jsx';
import { AssetsProvider } from './context/AssetsContext.jsx';
import { AccountProvider } from './context/AccountContext.jsx';
import { AppShell } from './components/layout/AppShell.jsx';
import { Spinner } from './components/ui/States.jsx';
import { AuthPage } from './pages/AuthPage.jsx';
import { TerminalPage } from './pages/TerminalPage.jsx';

// Secondary pages (and Recharts) load on first visit.
const PortfolioPage = lazy(() => import('./pages/PortfolioPage.jsx').then((m) => ({ default: m.PortfolioPage })));
const HistoryPage = lazy(() => import('./pages/HistoryPage.jsx').then((m) => ({ default: m.HistoryPage })));
const SignalsPage = lazy(() => import('./pages/SignalsPage.jsx').then((m) => ({ default: m.SignalsPage })));
const page = (el) => <Suspense fallback={<Spinner className="h-full" />}>{el}</Suspense>;

function RequireAuth({ children }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <Spinner label="Restoring your session…" className="h-full" />;
  if (status !== 'authenticated') return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return children;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<AuthPage mode="login" />} />
      <Route path="/register" element={<AuthPage mode="register" />} />
      <Route
        element={
          <RequireAuth>
            <AssetsProvider>
              <AccountProvider>
                <AppShell />
              </AccountProvider>
            </AssetsProvider>
          </RequireAuth>
        }
      >
        <Route index element={<TerminalPage />} />
        <Route path="portfolio" element={page(<PortfolioPage />)} />
        <Route path="history" element={page(<HistoryPage />)} />
        <Route path="signals" element={page(<SignalsPage />)} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
