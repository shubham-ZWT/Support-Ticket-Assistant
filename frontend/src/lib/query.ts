'use client';

import { useQuery, type QueryKey, type UseQueryOptions, type UseQueryResult } from '@tanstack/react-query';
import { usePendingFlag } from './loadTracker';
import type { ApiError } from './http';

/**
 * `useQuery` that also tells the page gate (PageGate) whether its first load is still running, so a page stays
 * behind one spinner until all of its data has arrived. Use this for every query that feeds a page's first paint.
 */
export function useTrackedQuery<TData, TKey extends QueryKey = QueryKey>(options: UseQueryOptions<TData, ApiError, TData, TKey>): UseQueryResult<TData, ApiError> {
  const query = useQuery<TData, ApiError, TData, TKey>(options);
  // isLoading = fetching for the first time with nothing cached. Disabled queries are never "loading".
  usePendingFlag(query.isLoading);
  return query;
}
