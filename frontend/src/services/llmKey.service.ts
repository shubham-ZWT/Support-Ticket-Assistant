import { http } from '@/lib/http';
import type { LlmKeyStatus } from '@/lib/types';

const url = (tenantId: string) => `/admin/tenants/${tenantId}/llm-key`;

export const llmKeyService = {
  get: (tenantId: string) => http.get<LlmKeyStatus>(url(tenantId)).then((r) => r.data),
  /** The key travels once, over the panel's own same-origin proxy, and is never returned. */
  save: (tenantId: string, apiKey: string) => http.put<LlmKeyStatus>(url(tenantId), { apiKey }).then((r) => r.data),
  test: (tenantId: string) => http.post<LlmKeyStatus>(`${url(tenantId)}/test`).then((r) => r.data),
  setBackup: (tenantId: string, useBackupKey: boolean) => http.patch<LlmKeyStatus>(url(tenantId), { useBackupKey }).then((r) => r.data),
  remove: (tenantId: string) => http.delete(url(tenantId)).then(() => undefined),
};
