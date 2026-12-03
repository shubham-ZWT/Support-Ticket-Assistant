import { http } from '@/lib/http';
import type { ConfigInput, Tenant, TenantConfig, TenantDetail } from '@/lib/types';

export interface CreateTenantBody {
  name: string;
  slug: string;
  config: ConfigInput;
}

export const tenantsService = {
  list: () => http.get<Tenant[]>('/admin/tenants').then((r) => r.data),
  get: (id: string) => http.get<TenantDetail>(`/admin/tenants/${id}`).then((r) => r.data),
  create: (body: CreateTenantBody) => http.post<TenantDetail>('/admin/tenants', body).then((r) => r.data),
  setStatus: (id: string, status: 'active' | 'suspended') => http.patch<Tenant>(`/admin/tenants/${id}`, { status }).then((r) => r.data),
  /** Irreversible. The slug must be repeated as confirmation. */
  remove: (id: string, confirm: string) => http.delete(`/admin/tenants/${id}`, { data: { confirm } }).then(() => undefined),
  saveConfig: (id: string, body: ConfigInput) => http.put<TenantConfig>(`/admin/tenants/${id}/config`, body).then((r) => r.data),
  configVersions: (id: string) => http.get<TenantConfig[]>(`/admin/tenants/${id}/config/versions`).then((r) => r.data),
};
