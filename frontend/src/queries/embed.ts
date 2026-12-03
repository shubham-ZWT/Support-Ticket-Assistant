'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTrackedQuery } from '@/lib/query';
import { qk } from '@/lib/queryKeys';
import { embedService } from '@/services/embed.service';

export const useApiKeys = (tenantId: string) => useTrackedQuery({ queryKey: qk.apiKeys(tenantId), queryFn: () => embedService.keys(tenantId) });
export const useEmbedInfo = (tenantId: string) => useTrackedQuery({ queryKey: qk.embedInfo(tenantId), queryFn: () => embedService.info(tenantId) });
export const useWidgetConfig = (tenantId: string) => useTrackedQuery({ queryKey: qk.widget(tenantId), queryFn: () => embedService.widget(tenantId) });

export function useSaveWidget(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: unknown) => embedService.saveWidget(tenantId, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.widget(tenantId) }),
  });
}

export function useUploadLogo(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => embedService.uploadLogo(tenantId, file),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.widget(tenantId) }),
  });
}

export function useRemoveLogo(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => embedService.removeLogo(tenantId),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.widget(tenantId) }),
  });
}

export function useCreateApiKey(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: unknown) => embedService.createKey(tenantId, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.apiKeys(tenantId) }),
  });
}

export function useUpdateApiKey(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { keyId: string; body: unknown }) => embedService.updateKey(tenantId, v.keyId, v.body),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.apiKeys(tenantId) }),
  });
}

export function useRevokeApiKey(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (keyId: string) => embedService.revokeKey(tenantId, keyId),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.apiKeys(tenantId) }),
  });
}
