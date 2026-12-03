'use client';

import { keepPreviousData, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTrackedQuery } from '@/lib/query';
import { qk } from '@/lib/queryKeys';
import type { UsageRange } from '@/lib/types';
import { usageService, type BudgetBody } from '@/services/usage.service';

/** The previous range stays on screen while the next one loads, so switching 14 days / 30 days / this month does not flash. */
export const useUsageReport = (tenantId: string, range: UsageRange) =>
  useTrackedQuery({ queryKey: qk.usage(tenantId, range), queryFn: () => usageService.report(tenantId, range), placeholderData: keepPreviousData, refetchInterval: 60_000 });

export const useModels = (tenantId: string) => useTrackedQuery({ queryKey: qk.models(tenantId), queryFn: () => usageService.models(tenantId), staleTime: 5 * 60_000 });

export const useSpendOverview = () => useTrackedQuery({ queryKey: qk.spend, queryFn: usageService.overview, refetchInterval: 60_000 });

export function useSetBudget(tenantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: BudgetBody) => usageService.setBudget(tenantId, body),
    // The budget shows on the usage page and in the operator's overview.
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['tenant', tenantId, 'usage'] }), qc.invalidateQueries({ queryKey: qk.spend })]),
  });
}
