import type { NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { AuthContext, Role } from '../../auth/permissions';
import { resolveSession } from '../../auth/session.service';
import { forbidden, notFound, unauthorized } from '../../lib/errors';
import { originAllowed } from '../../lib/origin';
import { resolveApiKey } from '../../tenants/tenant.service';

declare module 'express-serve-static-core' {
  interface Request {
    /** Set by `authenticate` for panel (/admin) routes. */
    auth?: AuthContext;
    /** Set by `requireTenantKey` for public (widget/API) routes. */
    tenantId?: string;
    apiKey?: { id: string; kind: 'publishable' | 'secret'; rateLimitPerMin: number; dailyMessageCap: number };
  }
}

/**
 * Guards /admin/*: the caller must present a valid session (`Authorization: Bearer <token>`).
 * Sets `req.auth` with the user's id, role and tenant. Revoked, expired, idle or disabled sessions and suspended
 * tenants are rejected here, on every request.
 */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const match = /^Bearer\s+(\S+)$/i.exec(req.header('authorization') ?? '');
  if (!match) throw unauthorized('Please sign in.');
  req.auth = await resolveSession(match[1]!);
  next();
}

/** Allows only the listed roles. Must run after `authenticate`. */
export function requireRole(...roles: readonly Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) throw unauthorized('Please sign in.');
    if (!roles.includes(req.auth.role)) throw forbidden('Your role does not allow this.');
    next();
  };
}

/**
 * For routes under /tenants/:id: a super admin may open any tenant, everyone else only their own.
 * Another tenant's id answers 404 (not 403), so it cannot be used to find out which tenants exist.
 */
export function tenantScope(req: Request, _res: Response, next: NextFunction) {
  const auth = req.auth;
  if (!auth) throw unauthorized('Please sign in.');
  if (auth.role !== 'super_admin' && req.params.id !== auth.tenantId) throw notFound('Tenant not found');
  next();
}

/**
 * Guards /v1/*: per-tenant key in `x-api-key`. Sets `req.tenantId` and `req.apiKey`.
 *
 * - Publishable (`pk_`) keys are browser keys: the request must carry an Origin on the key's allow-list.
 *   Origin can be forged by a script, so this stops other *websites* from reusing the key; the per-key
 *   rate limit and daily cap are what bound abuse.
 * - Secret (`sk_`) keys are refused when a browser Origin is present: a secret in page source is no secret.
 */
export async function requireTenantKey(req: Request, _res: Response, next: NextFunction) {
  const presented = req.header('x-api-key');
  if (!presented) throw unauthorized('Missing x-api-key');

  const resolved = await resolveApiKey(presented);
  if (!resolved) throw unauthorized('Invalid API key');

  // Browsers omit Origin on same-origin GETs (e.g. a page served from the API's own host, like the demo page).
  // Sec-Fetch-Site is set by the browser and cannot be changed by page scripts, so for a same-origin request
  // the origin is the request's own scheme + host, and it still has to be on the key's allow-list.
  let origin = req.header('origin');
  if (!origin && req.header('sec-fetch-site') === 'same-origin') origin = `${req.protocol}://${req.get('host')}`;
  if (resolved.kind === 'publishable') {
    if (!origin || !originAllowed(origin, resolved.allowedOrigins)) throw forbidden('Origin not allowed for this key');
  } else if (origin) {
    throw forbidden('Secret keys must not be used from a browser. Use a publishable key.');
  }

  req.tenantId = resolved.tenantId;
  req.apiKey = { id: resolved.keyId, kind: resolved.kind, rateLimitPerMin: resolved.rateLimitPerMin, dailyMessageCap: resolved.dailyMessageCap };
  next();
}

/** Per-key request limit (each key has its own budget, so one busy site cannot starve another). */
export const perKeyRateLimit = rateLimit({
  windowMs: 60_000,
  limit: (req) => req.apiKey?.rateLimitPerMin ?? 30,
  keyGenerator: (req) => req.apiKey?.id ?? 'anonymous',
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'rate_limited', message: 'Too many requests. Please slow down.' } },
});
