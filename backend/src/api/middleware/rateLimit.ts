import type { NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../../config/env';
import { safeEqual } from '../../lib/crypto';

declare module 'express-serve-static-core' {
  interface Request {
    /** The visitor's address: the real one when the admin panel vouched for it, otherwise the connection's. */
    clientIp?: string;
  }
}

const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const VALID_IP = /^[0-9a-f:.]{2,45}$/i;

/**
 * Works out who is really calling.
 *
 * The admin panel's own server is the one making the request, so the socket address is always the panel. It
 * therefore passes the visitor's address in `x-client-ip` and proves it is the panel with `x-panel-secret`. Anyone
 * else sending `x-client-ip` is ignored, so the header cannot be used to dodge a limit or to pin blame on another IP.
 * Direct callers (the widget's browsers) are identified by the connection, honouring TRUST_PROXY_HOPS.
 */
export function resolveClientIp(req: Request, _res: Response, next: NextFunction) {
  const secret = env.PANEL_PROXY_SECRET;
  const presented = req.header('x-panel-secret');
  const claimed = req.header('x-client-ip');
  if (secret && presented && claimed && VALID_IP.test(claimed) && safeEqual(presented, secret)) req.clientIp = claimed;
  else req.clientIp = req.ip ?? req.socket.remoteAddress ?? 'unknown';
  next();
}

/**
 * A rate-limit bucket key for an address. IPv6 users get a whole /64 to themselves (they can pick any address inside
 * it for free), so grouping by /64 stops one person from escaping a limit by rotating addresses.
 */
export function ipKey(ip: string | undefined): string {
  if (!ip) return 'unknown';
  const mapped = IPV4_MAPPED.exec(ip);
  if (mapped) return mapped[1]!;
  if (!ip.includes(':')) return ip;
  const [head] = ip.split('%'); // drop a zone id
  const groups = head!.split('::')[0]!.split(':'); // everything before any "::" compression
  return `${groups.slice(0, 4).join(':')}::/64`;
}

const body429 = { error: { code: 'rate_limited', message: 'Too many requests. Please slow down and try again shortly.' } };

interface LimitOptions {
  windowMs: number;
  /** Read on every request, so a changed setting applies without rebuilding the app. */
  limit: () => number;
  key: (req: Request) => string;
}

function limiter({ windowMs, limit, key }: LimitOptions) {
  return rateLimit({
    windowMs,
    limit: () => limit(),
    keyGenerator: (req) => key(req as Request),
    standardHeaders: true,
    legacyHeaders: false,
    message: body429,
    validate: false, // keys are built here, deliberately (see ipKey)
  });
}

const byIp = (req: Request) => `ip:${ipKey(req.clientIp)}`;
/** Per signed-in user. Falls back to the address if (against the middleware order) nobody is signed in. */
const byUser = (req: Request) => (req.auth ? `user:${req.auth.userId}` : byIp(req));

/** Each factory returns a fresh limiter with its own counters, so build them once per app. */
export const limiters = {
  /** Public widget API, per visitor address. (Each key also has its own per-key limit.) */
  publicApi: () => limiter({ windowMs: 60_000, limit: () => env.RATE_LIMIT_V1_IP_PER_MIN, key: byIp }),
  /** All /admin traffic per address, before authentication. */
  adminIp: () => limiter({ windowMs: 60_000, limit: () => env.RATE_LIMIT_ADMIN_IP_PER_MIN, key: byIp }),
  /** All /admin traffic per signed-in user, after authentication. */
  adminUser: () => limiter({ windowMs: 60_000, limit: () => env.RATE_LIMIT_ADMIN_USER_PER_MIN, key: byUser }),
  /** The expensive calls (model and embedding spend), per signed-in user. */
  heavy: () => limiter({ windowMs: 60_000, limit: () => env.RATE_LIMIT_HEAVY_PER_MIN, key: byUser }),
  /** Credential endpoints, per address. */
  auth: () => limiter({ windowMs: 10 * 60_000, limit: () => env.RATE_LIMIT_AUTH_PER_10MIN, key: byIp }),
};

/**
 * Shared by several routers, so there is exactly one counter per user: the playground, search and uploads all draw
 * from the same budget, and sign-in attempts from the same address add up across the credential routes.
 */
export const heavyLimit = limiters.heavy();
export const authLimit = limiters.auth();
