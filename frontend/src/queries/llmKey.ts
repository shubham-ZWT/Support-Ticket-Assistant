'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTrackedQuery } from '@/lib/query';
import { qk } from '@/lib/queryKeys';
import { llmKeyService } from '@/services/llmKey.service';

export const useLlmKey = (tenantId: string) => useTrackedQuery({ queryKey: qk.llmKey(tenantId), queryFn: () => llmKeyService.get(tenantId) });

/** Every change returns the new status; the usage report also depends on which key is in use, so both are refreshed. */
function useKeyMutation<V>(tenantId: string, fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.llmKey(tenantId) });
      void qc.invalidateQueries({ queryKey: ['tenant', tenantId, 'usage'] });
    },
  });
}

export const useSaveLlmKey = (tenantId: string) => useKeyMutation(tenantId, (apiKey: string) => llmKeyService.save(tenantId, apiKey));
export const useTestLlmKey = (tenantId: string) => useKeyMutation<void>(tenantId, () => llmKeyService.test(tenantId));
export const useRemoveLlmKey = (tenantId: string) => useKeyMutation<void>(tenantId, () => llmKeyService.remove(tenantId));
export const useSetLlmKeyBackup = (tenantId: string) => useKeyMutation(tenantId, (on: boolean) => llmKeyService.setBackup(tenantId, on));
