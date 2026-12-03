import { NextResponse, type NextRequest } from 'next/server';
import { BACKEND_URL, clearSessionCookie, fail, refuseCrossSite, sessionToken, visitorHeaders } from '@/lib/server/auth';

export const dynamic = 'force-dynamic';

/**
 * Same-origin proxy to the backend's /admin API. It forwards the signed-in user's session token (taken from the
 * HttpOnly cookie, so page scripts never hold it); the backend decides what that person may do. Request and response
 * bodies are streamed, which keeps large document uploads out of memory.
 */
async function proxy(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const token = sessionToken(req);
  if (!token) return fail(401, 'unauthorized', 'Please sign in.');

  const { path } = await ctx.params;
  const url = `${BACKEND_URL}/admin/${path.map(encodeURIComponent).join('/')}${req.nextUrl.search}`;

  const headers = new Headers({ authorization: `Bearer ${token}` });
  const contentType = req.headers.get('content-type');
  if (contentType) headers.set('content-type', contentType);
  for (const [k, v] of Object.entries(visitorHeaders(req))) headers.set(k, v);

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method: req.method,
      headers,
      body: hasBody ? req.body : undefined,
      // Required by Node's fetch when streaming a request body.
      ...(hasBody ? { duplex: 'half' } : {}),
      cache: 'no-store',
    } as RequestInit);
  } catch {
    return fail(502, 'backend_unreachable', `Cannot reach the backend at ${BACKEND_URL}. Is it running?`);
  }

  const res = new NextResponse(upstream.status === 204 ? null : upstream.body, {
    status: upstream.status,
    headers: { 'content-type': upstream.headers.get('content-type') ?? 'application/json' },
  });
  // The backend ended the session (expired, signed out elsewhere, user disabled): drop the dead cookie.
  if (upstream.status === 401) clearSessionCookie(res);
  return res;
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE };
