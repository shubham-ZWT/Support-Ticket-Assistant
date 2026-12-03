import { http } from '@/lib/http';
import type { BudgetState, ModelInUse, SpendRow, UsageRange, UsageReport } from '@/lib/types';

export interface BudgetBody {
  /** Dollars per month; null removes the limit. */
  monthlyUsd: number | null;
  alertPct?: number;
}

export const usageService = {
  report: (tenantId: string, range: UsageRange) => http.get<UsageReport>(`/admin/tenants/${tenantId}/usage`, { params: { range } }).then((r) => r.data),
  models: (tenantId: string) => http.get<ModelInUse[]>(`/admin/tenants/${tenantId}/models`).then((r) => r.data),
  /** Platform operator only. */
  setBudget: (tenantId: string, body: BudgetBody) => http.put<{ state: BudgetState }>(`/admin/tenants/${tenantId}/budget`, body).then((r) => r.data),
  overview: () => http.get<SpendRow[]>('/admin/usage-overview').then((r) => r.data),
};
