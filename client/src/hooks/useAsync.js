import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Run an async loader and track { data, error, loading }.
 * `reload()` re-runs it; background reloads keep the previous data on screen
 * (no flash of a spinner) and only replace it on success.
 */
export function useAsync(loader, deps = []) {
  const [state, setState] = useState({ data: undefined, error: null, loading: true });
  const seq = useRef(0);
  const load = useRef(loader);
  load.current = loader;

  const run = useCallback(async ({ background = false } = {}) => {
    const id = ++seq.current;
    if (!background) setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await load.current();
      if (id === seq.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (id === seq.current) setState((s) => ({ data: background ? s.data : undefined, error, loading: false }));
    }
  }, []);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void run(), deps);

  return { ...state, reload: run, refresh: () => run({ background: true }) };
}
