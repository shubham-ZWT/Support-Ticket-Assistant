import { create } from 'zustand';
import type { AccountUser, Me } from '@/lib/types';

type Tenant = NonNullable<Me['tenant']>;

/**
 * Who is signed in, for the whole panel. The server is the source of truth (see `useSessionSync`); this store holds
 * the last answer so any component, and the axios interceptor, can read it without a hook or a request.
 */
interface AuthState {
  /**
   * `unknown` until the first /api/session answer arrives; `unavailable` when the server could not be reached, which
   * says nothing about whether the person is signed in (they stay signed in; we just cannot confirm it yet).
   */
  status: 'unknown' | 'authenticated' | 'anonymous' | 'unavailable';
  user: AccountUser | null;
  tenant: Tenant | null;
  setSession: (me: Me) => void;
  setAnonymous: () => void;
  setUnavailable: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  status: 'unknown',
  user: null,
  tenant: null,
  setSession: (me) => (me.authenticated && me.user ? set({ status: 'authenticated', user: me.user, tenant: me.tenant ?? null }) : set({ status: 'anonymous', user: null, tenant: null })),
  setAnonymous: () => set({ status: 'anonymous', user: null, tenant: null }),
  // Someone already confirmed as signed in stays signed in through a blip.
  setUnavailable: () => set((s) => (s.status === 'authenticated' ? s : { status: 'unavailable' })),
}));
