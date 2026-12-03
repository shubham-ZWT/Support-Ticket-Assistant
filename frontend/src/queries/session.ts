'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { qk } from '@/lib/queryKeys';
import { authService } from '@/services/auth.service';
import { useAuthStore } from '@/stores/auth.store';

/**
 * Keeps the auth store in step with the server's idea of who is signed in. Mounted once, near the root.
 * Not tracked by the page gate: the shell decides what to show from the store's `status`.
 */
export function useSessionSync() {
  const setSession = useAuthStore((s) => s.setSession);
  const setUnavailable = useAuthStore((s) => s.setUnavailable);
  const query = useQuery({
    queryKey: qk.session,
    queryFn: authService.session,
    staleTime: 60_000,
    // A restarting backend is a blip, not a logout: ask again a few times, then every few seconds until it answers.
    retry: 3,
    retryDelay: (n) => Math.min(1000 * 2 ** n, 8000),
    refetchInterval: (q) => (q.state.status === 'error' ? 5000 : false),
    refetchOnWindowFocus: true,
  });
  useEffect(() => {
    // Only a real answer changes who is signed in. An error means we could not ask, which proves nothing.
    if (query.data) setSession(query.data);
    else if (query.isError) setUnavailable();
  }, [query.data, query.isError, setSession, setUnavailable]);
  return query;
}

export function useLogin() {
  const qc = useQueryClient();
  const setSession = useAuthStore((s) => s.setSession);
  return useMutation({
    mutationFn: (v: { email: string; password: string }) => authService.login(v.email, v.password),
    onSuccess: async ({ user }) => {
      qc.clear(); // nothing from a previous account may linger
      setSession({ authenticated: true, user });
      await qc.invalidateQueries({ queryKey: qk.session }); // fills in the tenant
    },
  });
}

export function useAcceptInvite() {
  const qc = useQueryClient();
  const setSession = useAuthStore((s) => s.setSession);
  return useMutation({
    mutationFn: (v: { token: string; password: string; name?: string }) => authService.acceptInvite(v.token, v.password, v.name),
    onSuccess: async ({ user }) => {
      qc.clear();
      setSession({ authenticated: true, user });
      await qc.invalidateQueries({ queryKey: qk.session });
    },
  });
}

export function useLogout() {
  const qc = useQueryClient();
  const setAnonymous = useAuthStore((s) => s.setAnonymous);
  return useMutation({
    mutationFn: authService.logout,
    onSettled: () => {
      setAnonymous();
      qc.clear(); // the next person on this browser starts with an empty cache
    },
  });
}

export const useForgotPassword = () => useMutation({ mutationFn: (email: string) => authService.forgotPassword(email) });
export const useResetPassword = () => useMutation({ mutationFn: (v: { token: string; password: string }) => authService.resetPassword(v.token, v.password) });
export const useChangePassword = () => useMutation({ mutationFn: (v: { currentPassword: string; newPassword: string }) => authService.changePassword(v.currentPassword, v.newPassword) });
