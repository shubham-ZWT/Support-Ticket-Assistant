import { useId, useLayoutEffect } from 'react';

/**
 * Tracks which queries are still waiting for their FIRST data (nothing cached, no error yet). A page uses this to
 * stay hidden behind a spinner until everything it needs for its first paint has arrived, so content appears in
 * one go instead of piece by piece. Refetches and cached data never count as pending.
 */
const pending = new Set<string>();
const listeners = new Set<() => void>();

function mark(id: string, on: boolean) {
  const had = pending.has(id);
  if (on === had) return;
  if (on) pending.add(id);
  else pending.delete(id);
  listeners.forEach((l) => l());
}

export const subscribePending = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const anyPending = () => pending.size > 0;

/** For components with no data hook of their own that still mean "not ready yet" (the route loading fallback). */
export function usePendingWhileMounted() {
  usePendingFlag(true);
}

/** Registers the calling component as "not ready" while `loading` is true. Used by `useTrackedQuery`. */
export function usePendingFlag(loading: boolean) {
  const id = useId();
  // A layout effect, so the page is already marked pending before the browser paints its first frame.
  useLayoutEffect(() => {
    mark(id, loading);
    return () => mark(id, false);
  }, [id, loading]);
}
