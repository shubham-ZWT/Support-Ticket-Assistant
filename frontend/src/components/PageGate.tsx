'use client';

import { Loader2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { anyPending, subscribePending, usePendingWhileMounted } from '@/lib/loadTracker';

/** Centred spinner. It fades in after a beat, so a load that finishes straight away never flashes it. */
export function PageSpinner() {
  return (
    <div className="flex min-h-[40vh] items-center justify-center" role="status" aria-label="Loading" style={{ animation: 'fade-in 200ms ease-out 150ms both' }}>
      <Loader2 className="size-6 animate-spin text-muted" aria-hidden />
    </div>
  );
}

/**
 * The route's loading fallback. It draws nothing itself (the gate's spinner is the one you see); it only tells the gate
 * the next page has not mounted yet, so the gate does not reveal an empty page whose data hooks have not started.
 */
export function RouteLoading() {
  usePendingWhileMounted();
  return null;
}

/**
 * Keeps a page hidden behind a spinner until its first data has arrived, then shows it all at once. Mount it with
 * `key={pathname}` so each page change gets a fresh gate. It only guards that first reveal: filters, tabs and
 * background refreshes inside the page never bring the spinner back.
 */
export function PageGate({ children }: { children: React.ReactNode }) {
  const pending = useSyncExternalStore(subscribePending, anyPending, () => false);
  const [ready, setReady] = useState(false);

  // Children register their loading state in their own layout effects, which run before this one. Reading the live
  // value here (not the one captured at render) is what makes that ordering work.
  useLayoutEffect(() => {
    if (!anyPending()) setReady(true);
  }, [pending]);

  // Never trap the page behind the spinner, whatever happens to a request.
  useEffect(() => {
    const t = setTimeout(() => setReady(true), 8000);
    return () => clearTimeout(t);
  }, []);

  return (
    <>
      {ready ? null : <PageSpinner />}
      {/* Rendered while hidden (not unmounted) so its requests start at once, and autofocus still works. */}
      <div className={ready ? 'fade-in' : 'pointer-events-none h-0 overflow-hidden opacity-0'} aria-hidden={!ready}>
        {children}
      </div>
    </>
  );
}
