import { NextResponse, type NextRequest } from 'next/server';
import { backend, clearSessionCookie, fail, refuseCrossSite, sessionToken, setSessionCookie } from '@/lib/server/auth';

export const dynamic = 'force-dynamic';

interface LoginResponse {
  token: string;
  expiresAt: string;
  user: unknown;
}

/** Who is signed in. `authenticated: false` (200) is an answer; 503 means we could not ask, which says nothing about the session. */
export async function GET(req: NextRequest) {
  const token = sessionToken(req);
  if (!token) return NextResponse.json({ authenticated: false });
  const me = await backend<{ user: unknown; tenant: unknown }>(req, '/auth/me', { token });
  if (me.status === 200) return NextResponse.json({ authenticated: true, ...me.data });
  // Only the backend saying "this session is not valid" ends the session. If it is down, restarting, or overloaded we
  // do not know, so say so (503) and keep the cookie: the person is still signed in once it is back.
  if (me.status === 401 || me.status === 403) {
    const res = NextResponse.json({ authenticated: false });
    clearSessionCookie(res); // expired, revoked or suspended: stop sending it
    return res;
  }
  return NextResponse.json({ authenticated: false, unavailable: true }, { status: 503 });
}

/** Sign in. The token goes into an HttpOnly cookie and is never returned to the page. */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
  if (typeof body?.email !== 'string' || typeof body?.password !== 'string') return fail(400, 'bad_request', 'Enter your email and password.');
  const r = await backend<LoginResponse>(req, '/auth/login', { method: 'POST', json: { email: body.email, password: body.password } });
  if (r.status !== 200) return NextResponse.json(r.data, { status: r.status });
  const res = NextResponse.json({ user: r.data.user });
  setSessionCookie(res, r.data.token, r.data.expiresAt);
  return res;
}

export async function DELETE(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const token = sessionToken(req);
  if (token) await backend(req, '/auth/logout', { method: 'POST', token });
  const res = NextResponse.json({ ok: true });
  clearSessionCookie(res);
  return res;
}
