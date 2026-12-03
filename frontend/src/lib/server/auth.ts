import { NextResponse, type NextRequest } from 'next/server';

/**
 * The panel's own server is the only thing that talks to the backend. The browser holds one HttpOnly cookie with the
 * backend's session token; this module reads it, forwards it as a Bearer token, and never exposes it to page scripts.
 */
export const SESSION_COOKIE = 'sta_session';
export const BACKEND_URL = (process.env.BACKEND_URL ?? 'http://localhost:4000').replace(/\/$/, '');

export const fail = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status });

export function sessionToken(req: NextRequest): string | undefined {
  return req.cookies.get(SESSION_COOKIE)?.value || undefined;
}

export function setSessionCookie(res: NextResponse, token: string, expiresAt: string) {
  const maxAge = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
  res.cookies.set(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge });
}

export function clearSessionCookie(res: NextResponse) {
  res.cookies.set(SESSION_COOKIE, '', { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 0 });
}

/**
 * The addresses the panel is served from besides the one a request arrives on, from PANEL_ALLOWED_ORIGINS (full origins,
 * comma separated). A tunnel or reverse proxy often rewrites the Host header, so the browser's Origin (the address in the
 * address bar) no longer matches it even though the page really is ours. Listing it here says so.
 */
function allowedOrigins(): Set<string> {
  const out = new Set<string>();
  for (const raw of (process.env.PANEL_ALLOWED_ORIGINS ?? '').split(',')) {
    try {
      if (raw.trim()) out.add(new URL(raw.trim()).origin);
    } catch {
      // ignore an entry that is not a URL
    }
  }
  return out;
}

/**
 * Cross-site request forgery guard for anything that changes state. SameSite=Lax already keeps the cookie off
 * cross-site POSTs; this also refuses a browser that says the request came from another origin. The request's own host
 * is always fine; any other origin must be listed in PANEL_ALLOWED_ORIGINS.
 */
export function sameOrigin(req: NextRequest): boolean {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const origin = req.headers.get('origin');
  if (!origin) return true; // non-browser caller: it has no ambient cookie to abuse
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  // The address the browser used can arrive as the Host header or, behind a proxy or tunnel, as X-Forwarded-Host
  // (possibly a comma list). Either one matching the Origin means the page really is served here.
  const hosts = [...(req.headers.get('x-forwarded-host') ?? '').split(','), req.headers.get('host') ?? ''].map((h) => h.trim()).filter(Boolean);
  return hosts.includes(parsed.host) || allowedOrigins().has(parsed.origin);
}

/**
 * The response for a request `sameOrigin` refused, or null when it is fine. It names the origin and the address the
 * panel saw, and logs the same on the server, so a wrongly refused sign-in (a new tunnel, a staging domain) is
 * fixed by reading the message rather than guessing. Nothing is revealed that the caller did not send itself.
 */
export function refuseCrossSite(req: NextRequest): NextResponse | null {
  if (sameOrigin(req)) return null;
  const origin = req.headers.get('origin') ?? '(none)';
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? '(none)';
  console.warn(`[panel] refused a ${req.method} to ${req.nextUrl.pathname}: Origin ${origin} does not match the address this server saw (${host}) and is not in PANEL_ALLOWED_ORIGINS`);
  return fail(
    403,
    'forbidden',
    `Refused: this request came from ${origin}, but the panel is being served at ${host}. If ${origin} is your own address, add it to PANEL_ALLOWED_ORIGINS in frontend/.env.local and restart the panel.`,
  );
}

/**
 * The visitor's address, so the backend's rate limits and audit log see the person, not this server.
 *
 * X-Forwarded-For is only as trustworthy as the proxy that wrote it: a browser can send its own, and a proxy
 * APPENDS the address it saw. So count back from the end by the number of proxies we run in front of this app
 * (PANEL_PROXY_HOPS, default 0 = none, forward nothing). The first entry is whatever the caller claimed; never use it.
 */
export function clientIp(req: NextRequest): string | undefined {
  const hops = Number(process.env.PANEL_PROXY_HOPS ?? 0);
  if (!Number.isInteger(hops) || hops < 1) return undefined;
  const chain = (req.headers.get('x-forwarded-for') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return chain[chain.length - hops] || undefined;
}

/** Headers that let the backend attribute a call to the visitor. Needs the secret the backend shares (PANEL_PROXY_SECRET). */
export function visitorHeaders(req: NextRequest): Record<string, string> {
  const secret = process.env.PANEL_PROXY_SECRET;
  const ip = clientIp(req);
  return secret && ip ? { 'x-panel-secret': secret, 'x-client-ip': ip } : {};
}

export interface BackendResult<T = unknown> {
  status: number;
  data: T;
}

/** A JSON call to the backend. Network failure becomes a 502 so callers handle one shape. */
export async function backend<T = unknown>(
  req: NextRequest,
  path: string,
  opts: { method?: string; json?: unknown; token?: string } = {},
): Promise<BackendResult<T>> {
  const headers = new Headers();
  if (opts.json !== undefined) headers.set('content-type', 'application/json');
  if (opts.token) headers.set('authorization', `Bearer ${opts.token}`);
  for (const [k, v] of Object.entries(visitorHeaders(req))) headers.set(k, v);
  const ua = req.headers.get('user-agent');
  if (ua) headers.set('user-agent', ua);
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined,
      cache: 'no-store',
    });
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    return { status: res.status, data: data as T };
  } catch {
    return { status: 502, data: { error: { code: 'backend_unreachable', message: `Cannot reach the backend at ${BACKEND_URL}. Is it running?` } } as T };
  }
}
