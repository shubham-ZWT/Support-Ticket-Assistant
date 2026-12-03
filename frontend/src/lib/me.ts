'use client';

import { useAuthStore } from '@/stores/auth.store';
import type { Role } from './types';

/** The signed-in person, from the auth store. `status` is `unknown` until the first answer from the server. */
export function useMe() {
  const status = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  const tenant = useAuthStore((s) => s.tenant);
  return { status, user: user ?? undefined, tenant, isSuper: user?.role === 'super_admin' };
}

export const ROLE_LABEL: Record<Role, string> = { super_admin: 'Super admin', tenant_admin: 'Tenant admin', agent: 'Agent' };

/** Where each role lands after signing in. */
export function homeFor(user: { role: Role; tenantId: string | null }): string {
  if (user.role === 'super_admin') return '/';
  return user.role === 'agent' ? `/tenants/${user.tenantId}/conversations` : `/tenants/${user.tenantId}/knowledge`;
}
