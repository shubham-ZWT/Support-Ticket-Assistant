'use client';

import { keepPreviousData, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTrackedQuery } from '@/lib/query';
import { qk } from '@/lib/queryKeys';
import { usersService, type InviteBody, type UpdateUserBody } from '@/services/users.service';

/** `tenantId` set: that tenant's team. Unset: every user on the platform (super admin only). */
export const useUsers = (tenantId?: string) => useTrackedQuery({ queryKey: qk.users(tenantId), queryFn: () => usersService.list(tenantId) });

/** One page of the audit log. The previous page stays on screen while the next one loads, so paging does not flash a spinner. */
export const useAuditLog = (page: number) =>
  useTrackedQuery({ queryKey: qk.audit(page), queryFn: () => usersService.audit(page), placeholderData: keepPreviousData });

export function useInviteUser(tenantId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: InviteBody) => usersService.invite(body, tenantId),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.users(tenantId) }),
  });
}

export function useUpdateUser(tenantId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { userId: string; body: UpdateUserBody }) => usersService.update(v.userId, v.body, tenantId),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.users(tenantId) }),
  });
}

export const useResendInvite = (tenantId?: string) => useMutation({ mutationFn: (userId: string) => usersService.resendInvite(userId, tenantId) });

export function useRemoveUser(tenantId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => usersService.remove(userId, tenantId),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.users(tenantId) }),
  });
}
