import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { Activity } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { Button } from '../components/ui/Button.jsx';
import { Field } from '../components/ui/Field.jsx';
import { DISCLAIMER } from '../components/layout/Disclaimer.jsx';
import { authApi } from '../api/endpoints.js';

const DEMO = { email: 'demo@tradesignal.local', password: 'Demo@12345' };

/** Client-side checks mirror the server's (it re-validates everything). */
function validate(mode, f) {
  const e = {};
  if (!/^\S+@\S+\.\S+$/.test(f.email)) e.email = 'Enter a valid email address';
  if (mode === 'register') {
    if (f.displayName.trim().length < 2) e.displayName = 'At least 2 characters';
    if (f.password.length < 8) e.password = 'At least 8 characters';
    else if (!/[A-Za-z]/.test(f.password) || !/\d/.test(f.password)) e.password = 'Use at least one letter and one number';
  } else if (!f.password) e.password = 'Enter your password';
  return e;
}

export function AuthPage({ mode }) {
  const { status, login, register } = useAuth();
  const location = useLocation();
  const [form, setForm] = useState({ email: '', password: '', displayName: '' });
  const [errors, setErrors] = useState({});
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState(null);
  const [busy, setBusy] = useState(false);
  // Offer the demo login only where it exists (public deployments leave it out).
  const [demo, setDemo] = useState(false);

  useEffect(() => {
    if (mode !== 'login') return undefined;
    let live = true;
    authApi.demoAvailable().then((ok) => live && setDemo(ok), () => {});
    return () => {
      live = false;
    };
  }, [mode]);

  if (status === 'authenticated') return <Navigate to={location.state?.from ?? '/'} replace />;

  const set = (k) => (ev) => {
    const next = { ...form, [k]: ev.target.value };
    setForm(next);
    if (touched) setErrors(validate(mode, next));
  };

  const submit = async (ev, creds) => {
    ev?.preventDefault();
    const values = creds ?? form;
    const e = creds ? {} : validate(mode, values);
    setTouched(true);
    setErrors(e);
    setServerError(null);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      if (mode === 'register') await register({ email: values.email, password: values.password, displayName: values.displayName.trim() });
      else await login(values.email, values.password);
    } catch (err) {
      // Map server field errors (details[].path = 'body.email') onto the form.
      const fieldErrors = {};
      for (const d of err.details ?? []) if (d.path) fieldErrors[d.path.replace('body.', '')] = d.message;
      setErrors(fieldErrors);
      setServerError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-2 text-lg font-semibold">
          <Activity className="text-accent" aria-hidden /> TradeSignal <span className="text-accent">AI</span>
        </div>
        <form onSubmit={submit} noValidate className="space-y-4 rounded-xl border border-line bg-panel p-6">
          <h1 className="text-base font-semibold">{mode === 'register' ? 'Create a paper-trading account' : 'Sign in'}</h1>
          {mode === 'register' && (
            <Field label="Display name" autoComplete="nickname" value={form.displayName} onChange={set('displayName')} error={errors.displayName} />
          )}
          <Field label="Email" type="email" autoComplete="email" value={form.email} onChange={set('email')} error={errors.email} />
          <Field
            label="Password"
            type="password"
            autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
            value={form.password}
            onChange={set('password')}
            error={errors.password}
            hint={mode === 'register' ? '8+ characters, with at least one letter and one number' : undefined}
          />
          {serverError && (
            <p role="alert" className="rounded-md border border-down/40 bg-down/10 p-2 text-xs text-down">
              {serverError}
            </p>
          )}
          <Button type="submit" className="w-full" loading={busy}>
            {mode === 'register' ? 'Create account' : 'Sign in'}
          </Button>
          {mode === 'login' && demo && (
            <Button variant="ghost" className="w-full" disabled={busy} onClick={() => submit(null, DEMO)}>
              Use the demo account
            </Button>
          )}
          <p className="text-center text-xs text-muted">
            {mode === 'register' ? (
              <>Already have an account? <Link to="/login" className="text-accent hover:underline">Sign in</Link></>
            ) : (
              <>New here? <Link to="/register" className="text-accent hover:underline">Create an account</Link> – you start with $100,000 of paper money.</>
            )}
          </p>
        </form>
        <p className="mt-4 text-center text-[11px] leading-relaxed text-muted">{DISCLAIMER}</p>
      </div>
    </div>
  );
}
