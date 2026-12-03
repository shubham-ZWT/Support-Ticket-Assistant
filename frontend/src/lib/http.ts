import axios, { AxiosError, isAxiosError } from 'axios';
import { useAuthStore } from '@/stores/auth.store';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface ErrorBody {
  error?: { message?: string; code?: string; details?: { fieldErrors?: Record<string, string[]> } };
}

/** Turns whatever axios threw into one ApiError whose message is safe to show to a person. */
function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (!isAxiosError(err)) return new ApiError(err instanceof Error ? err.message : 'Something went wrong.', 0);
  if (!err.response) return new ApiError(err.code === 'ECONNABORTED' ? 'The request took too long.' : 'Network error: could not reach the panel server.', 0, 'network');
  const body = (err.response.data ?? null) as ErrorBody | null;
  const fields = body?.error?.details?.fieldErrors;
  const detail = fields ? Object.entries(fields).map(([k, v]) => `${k}: ${v.join(', ')}`).join('; ') : '';
  const message = [body?.error?.message ?? `Request failed (${err.response.status})`, detail].filter(Boolean).join(' — ');
  return new ApiError(message, err.response.status, body?.error?.code);
}

const PUBLIC_PATHS = ['/login', '/forgot-password', '/reset-password', '/accept-invite'];

/**
 * The one HTTP client. Everything goes to the panel's own /api routes (same origin, so the HttpOnly session cookie
 * travels with it); the panel's server forwards to the backend. Services call this, components never do.
 */
export const http = axios.create({ baseURL: '/api', timeout: 60_000, headers: { Accept: 'application/json' } });

http.interceptors.response.use(
  (res) => res,
  (err: AxiosError) => {
    const apiErr = toApiError(err);
    // A 401 on a signed-in page means the session ended (expired, signed out elsewhere, account disabled).
    // The sign-in call itself also answers 401 for a wrong password, which must not trigger this.
    const url = err.config?.url ?? '';
    if (apiErr.status === 401 && !url.startsWith('/session') && !url.startsWith('/auth/')) {
      useAuthStore.getState().setAnonymous();
      if (typeof window !== 'undefined' && !PUBLIC_PATHS.some((p) => window.location.pathname.startsWith(p))) window.location.assign('/login');
    }
    return Promise.reject(apiErr);
  },
);
