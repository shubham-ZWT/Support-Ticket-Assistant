import { NextResponse, type NextRequest } from 'next/server';
import { backend, clearSessionCookie, fail, refuseCrossSite, sessionToken, setSessionCookie } from '@/lib/server/auth';

export const dynamic = 'force-dynamic';

/**
 * The account flows that are not "sign in": accepting an invitation, password reset, changing a password.
 * Only these three backend routes are reachable from here.
 */
const ACTIONS: Record<string, { path: string; needsSession: boolean; startsSession?: boolean }> = {
  'accept-invite': { path: '/auth/accept-invite', needsSession: false, startsSession: true },
  'forgot-password': { path: '/auth/forgot-password', needsSession: false },
  'reset-password': { path: '/auth/reset-password', needsSession: false },
  'change-password': { path: '/auth/change-password', needsSession: true },
};

export async function POST(req: NextRequest, ctx: { params: Promise<{ action: string }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const { action } = await ctx.params;
  const spec = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : undefined;
  if (!spec) return fail(404, 'not_found', 'Not found');

  const token = sessionToken(req);
  if (spec.needsSession && !token) return fail(401, 'unauthorized', 'Please sign in.');
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return fail(400, 'bad_request', 'Invalid request.');

  const r = await backend<{ token?: string; expiresAt?: string; user?: unknown }>(req, spec.path, { method: 'POST', json: body, token: spec.needsSession ? token : undefined });
  if (r.status === 204) return new NextResponse(null, { status: 204 });
  if (r.status !== 200 && r.status !== 202) {
    const res = NextResponse.json(r.data, { status: r.status });
    if (r.status === 401 && spec.needsSession) clearSessionCookie(res);
    return res;
  }
  if (spec.startsSession && r.data?.token && r.data.expiresAt) {
    const res = NextResponse.json({ user: r.data.user });
    setSessionCookie(res, r.data.token, r.data.expiresAt);
    return res;
  }
  return NextResponse.json({ ok: true }, { status: r.status });
}
