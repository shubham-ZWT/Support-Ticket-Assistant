import { http } from '@/lib/http';
import type { AccountUser, AuditRow, InviteResult, Page, Role } from '@/lib/types';

export interface InviteBody {
  email: string;
  name?: string;
  role: Role;
  /** Required when a super admin invites a tenant admin or agent from the platform page. */
  tenantId?: string;
}
export interface UpdateUserBody {
  name?: string;
  role?: 'tenant_admin' | 'agent';
  status?: 'active' | 'disabled';
}

/** `tenantId` selects the tenant-scoped team routes (tenant admins); without it, the platform-wide ones (super admin). */
const base = (tenantId?: string) => (tenantId ? `/admin/tenants/${tenantId}/users` : '/admin/users');

export const usersService = {
  list: (tenantId?: string) => http.get<AccountUser[]>(base(tenantId)).then((r) => r.data),
  invite: (body: InviteBody, tenantId?: string) => http.post<InviteResult>(base(tenantId), body).then((r) => r.data),
  update: (userId: string, body: UpdateUserBody, tenantId?: string) => http.patch<AccountUser>(`${base(tenantId)}/${userId}`, body).then((r) => r.data),
  resendInvite: (userId: string, tenantId?: string) => http.post<{ emailSent: boolean; inviteUrl?: string }>(`${base(tenantId)}/${userId}/resend-invite`).then((r) => r.data),
  remove: (userId: string, tenantId?: string) => http.delete(`${base(tenantId)}/${userId}`).then(() => undefined),
  audit: (page = 1, pageSize = 15) => http.get<Page<AuditRow>>('/admin/audit', { params: { page, pageSize } }).then((r) => r.data),
};
