'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useTrackedQuery } from '@/lib/query';
import { qk } from '@/lib/queryKeys';
import type { IngestionJob, SearchMode } from '@/lib/types';
import { kbService } from '@/services/kb.service';

const running = (jobs?: IngestionJob[]) => Boolean(jobs?.some((j) => j.status === 'queued' || j.status === 'processing'));

export const useDocuments = (tenantId: string) => useTrackedQuery({ queryKey: qk.documents(tenantId), queryFn: () => kbService.documents(tenantId) });

/** `docId` null means nothing is open, so nothing is fetched. */
export const useChunks = (tenantId: string, docId: string | null) =>
  useTrackedQuery({ queryKey: qk.chunks(tenantId, docId ?? ''), queryFn: () => kbService.chunks(tenantId, docId!), enabled: docId !== null });

/**
 * Ingestion jobs. Polls quickly while anything is still running, then stops; and keeps the documents list in step:
 * it is refreshed while jobs run and once more when the last one finishes.
 */
export function useJobs(tenantId: string) {
  const qc = useQueryClient();
  const wasActive = useRef(false);
  const query = useTrackedQuery({
    queryKey: qk.jobs(tenantId),
    queryFn: () => kbService.jobs(tenantId),
    refetchInterval: (q) => (running(q.state.data) ? 1500 : false),
  });
  useEffect(() => {
    const active = running(query.data);
    if (active || wasActive.current) void qc.invalidateQueries({ queryKey: qk.documents(tenantId) });
    wasActive.current = active;
  }, [query.data, qc, tenantId]);
  return query;
}

export function useUploadDocuments(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (files: File[]) => kbService.upload(tenantId, files),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: qk.jobs(tenantId) }), qc.invalidateQueries({ queryKey: qk.documents(tenantId) })]),
  });
}

export function useRemoveDocument(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (docId: string) => kbService.removeDocument(tenantId, docId),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.documents(tenantId) }),
  });
}

export const usePreviewDocument = (tenantId: string) => useMutation({ mutationFn: (file: File) => kbService.preview(tenantId, file) });

export const useSearchKb = (tenantId: string) =>
  useMutation({ mutationFn: (v: { query: string; mode: SearchMode; topK: number }) => kbService.search(tenantId, v) });
