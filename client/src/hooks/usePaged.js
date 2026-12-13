import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Keyset-paginated list: `fetchPage({ cursor, limit })` → { items, nextCursor }.
 * `refresh()` reloads the first page in the background (keeps rows on screen)
 * and resets paging; `loadMore()` appends the next page.
 */
export function usePaged(fetchPage, deps = [], { limit = 50 } = {}) {
  const [state, setState] = useState({ items: [], nextCursor: null, loading: true, loadingMore: false, error: null });
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const seq = useRef(0);

  const load = useCallback(
    async ({ background = false } = {}) => {
      const id = ++seq.current;
      setState((s) => ({ ...s, loading: !background, error: null }));
      try {
        const page = await fetchRef.current({ limit });
        if (id === seq.current) setState({ items: page.items, nextCursor: page.nextCursor, loading: false, loadingMore: false, error: null });
      } catch (error) {
        if (id === seq.current) setState((s) => ({ ...s, loading: false, error }));
      }
    },
    [limit]
  );

  const loadMore = useCallback(async () => {
    const cursor = state.nextCursor;
    if (!cursor) return;
    const id = seq.current;
    setState((s) => ({ ...s, loadingMore: true }));
    try {
      const page = await fetchRef.current({ limit, cursor });
      if (id === seq.current) setState((s) => ({ ...s, items: [...s.items, ...page.items], nextCursor: page.nextCursor, loadingMore: false }));
    } catch (error) {
      setState((s) => ({ ...s, loadingMore: false, error }));
    }
  }, [state.nextCursor, limit]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void load(), deps);

  return {
    ...state,
    hasMore: Boolean(state.nextCursor),
    loadMore,
    reload: () => load(),
    refresh: () => load({ background: true }),
  };
}
