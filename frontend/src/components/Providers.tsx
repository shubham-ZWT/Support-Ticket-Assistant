'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError } from '@/lib/http';
import { useSessionSync } from '@/queries/session';

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 5_000,
        refetchOnWindowFocus: false,
        // A 4xx will not get better by asking again; a dropped connection or a 5xx might.
        retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 1,
      },
    },
  });
}

/** Loads the signed-in user into the auth store once, for the whole app. */
function SessionBoundary({ children }: { children: React.ReactNode }) {
  useSessionSync();
  return <>{children}</>;
}

export function Providers({ children }: { children: React.ReactNode }) {
  // Created once per browser tab, never shared between requests on the server.
  const [client] = useState(makeClient);
  return (
    <QueryClientProvider client={client}>
      <SessionBoundary>{children}</SessionBoundary>
    </QueryClientProvider>
  );
}
