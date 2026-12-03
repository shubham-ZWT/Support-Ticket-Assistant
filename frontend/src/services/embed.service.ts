import { http } from '@/lib/http';
import type { ApiKeyCreated, ApiKeyRow, EmbedInfo, WidgetConfig } from '@/lib/types';

const base = (tenantId: string) => `/admin/tenants/${tenantId}`;

export const embedService = {
  keys: (tenantId: string) => http.get<ApiKeyRow[]>(`${base(tenantId)}/api-keys`).then((r) => r.data),
  createKey: (tenantId: string, body: unknown) => http.post<ApiKeyCreated>(`${base(tenantId)}/api-keys`, body).then((r) => r.data),
  updateKey: (tenantId: string, keyId: string, body: unknown) => http.patch(`${base(tenantId)}/api-keys/${keyId}`, body).then(() => undefined),
  revokeKey: (tenantId: string, keyId: string) => http.delete(`${base(tenantId)}/api-keys/${keyId}`).then(() => undefined),
  info: (tenantId: string) => http.get<EmbedInfo>(`${base(tenantId)}/embed-info`).then((r) => r.data),
  widget: (tenantId: string) => http.get<WidgetConfig>(`${base(tenantId)}/widget-config`).then((r) => r.data),
  saveWidget: (tenantId: string, body: unknown) => http.put<WidgetConfig>(`${base(tenantId)}/widget-config`, body).then((r) => r.data),
  uploadLogo: (tenantId: string, file: File) => {
    const form = new FormData();
    form.append('logo', file);
    return http.post<{ logoUrl: string }>(`${base(tenantId)}/widget-logo`, form).then((r) => r.data);
  },
  removeLogo: (tenantId: string) => http.delete(`${base(tenantId)}/widget-logo`).then(() => undefined),
};
