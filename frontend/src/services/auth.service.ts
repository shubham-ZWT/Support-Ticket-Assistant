import { http } from '@/lib/http';
import type { AccountUser, Me } from '@/lib/types';

/** Sign-in and the account flows. The session token lives in an HttpOnly cookie set by the panel server. */
export const authService = {
  session: () => http.get<Me>('/session').then((r) => r.data),
  login: (email: string, password: string) => http.post<{ user: AccountUser }>('/session', { email, password }).then((r) => r.data),
  logout: () => http.delete('/session').then(() => undefined),
  acceptInvite: (token: string, password: string, name?: string) =>
    http.post<{ user: AccountUser }>('/auth/accept-invite', { token, password, ...(name ? { name } : {}) }).then((r) => r.data),
  forgotPassword: (email: string) => http.post('/auth/forgot-password', { email }).then(() => undefined),
  resetPassword: (token: string, password: string) => http.post('/auth/reset-password', { token, password }).then(() => undefined),
  changePassword: (currentPassword: string, newPassword: string) => http.post('/auth/change-password', { currentPassword, newPassword }).then(() => undefined),
};
