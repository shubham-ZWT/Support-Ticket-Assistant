'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useTrackedQuery } from '@/lib/query';
import { qk } from '@/lib/queryKeys';
import type { CrawlItemState, CrawlRun } from '@/lib/webTypes';
import { kbWebService, type RunRequest } from '@/services/kbWeb.service';

const active = (runs?: CrawlRun[]) => Boolean(runs?.some((r) => r.status === 'running'));

export const useDiscover = (tenantId: string) => useMutation({ mutationFn: (url: string) => kbWebService.discover(tenantId, url) });

export const usePreviewPage = (tenantId: string) => useMutation({ mutationFn: (v: { url: string; root: string }) => kbWebService.preview(tenantId, v.url, v.root) });

export const useEstimateRun = (tenantId: string) => useMutation({ mutationFn: (body: RunRequest) => kbWebService.estimate(tenantId, body) });

/** One page of a sub-sitemap's URLs. Keeps showing the previous page while the next one loads. */
export const useSitemapUrls = (tenantId: string, p: { sitemap: string; root: string; q: string; offset: number; limit: number; enabled: boolean }) =>
  useQuery({
    queryKey: qk.webUrls(tenantId, p.sitemap, p.q, p.offset),
    queryFn: () => kbWebService.sitemapUrls(tenantId, p),
    enabled: p.enabled,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
  });

export const useSavedSource = (tenantId: string) => useTrackedQuery({ queryKey: qk.webSource(tenantId), queryFn: () => kbWebService.source(tenantId) });

/** Crawls, newest first. Polls while one is running, and keeps the documents list in step with what is being indexed. */
export function useCrawlRuns(tenantId: string) {
  const qc = useQueryClient();
  const wasActive = useRef(false);
  const query = useTrackedQuery({
    queryKey: qk.webRuns(tenantId),
    queryFn: () => kbWebService.runs(tenantId),
    refetchInterval: (q) => (active(q.state.data) ? 2000 : false),
  });
  useEffect(() => {
    const isActive = active(query.data);
    if (isActive || wasActive.current) void qc.invalidateQueries({ queryKey: qk.documents(tenantId) });
    wasActive.current = isActive;
  }, [query.data, qc, tenantId]);
  return query;
}

export const useRunItems = (tenantId: string, runId: string, state: CrawlItemState | 'all', offset: number, live: boolean) =>
  useQuery({
    queryKey: qk.webRunItems(tenantId, runId, state, offset),
    queryFn: () => kbWebService.items(tenantId, runId, { state: state === 'all' ? undefined : state, offset, limit: 50 }),
    placeholderData: keepPreviousData,
    refetchInterval: live ? 3000 : false,
  });

export function useStartRun(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: RunRequest) => kbWebService.start(tenantId, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.webRuns(tenantId) }),
  });
}

export function useRetryRun(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) => kbWebService.retry(tenantId, runId),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.webRuns(tenantId) }),
  });
}

export function useCancelRun(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) => kbWebService.cancel(tenantId, runId),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.webRuns(tenantId) }),
  });
}
