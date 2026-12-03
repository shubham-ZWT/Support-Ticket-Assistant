'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTrackedQuery } from '@/lib/query';
import { qk } from '@/lib/queryKeys';
import { tenantsService, type CreateTenantBody } from '@/services/tenants.service';
import type { ConfigInput } from '@/lib/types';

/** Every tenant. Only a super admin may call this, so pass `enabled: false` for everyone else. */
export const useTenants = (enabled = true) => useTrackedQuery({ queryKey: qk.tenants, queryFn: tenantsService.list, enabled });

export const useTenant = (id: string) => useTrackedQuery({ queryKey: qk.tenant(id), queryFn: () => tenantsService.get(id) });

export const useConfigVersions = (id: string) => useTrackedQuery({ queryKey: qk.configVersions(id), queryFn: () => tenantsService.configVersions(id) });

export function useCreateTenant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateTenantBody) => tenantsService.create(body),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.tenants }),
  });
}

export function useSaveConfig(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ConfigInput) => tenantsService.saveConfig(id, body),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: qk.tenant(id), exact: true }), qc.invalidateQueries({ queryKey: qk.configVersions(id) })]),
  });
}

export function useSetTenantStatus(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (status: 'active' | 'suspended') => tenantsService.setStatus(id, status),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: qk.tenants }), qc.invalidateQueries({ queryKey: qk.tenant(id), exact: true })]),
  });
}

export function useDeleteTenant(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (slug: string) => tenantsService.remove(id, slug),
    onSuccess: () => {
      // Drop everything cached for the tenant without refetching it (it no longer exists).
      qc.removeQueries({ queryKey: ['tenant', id] });
      return qc.invalidateQueries({ queryKey: qk.tenants });
    },
  });
}
