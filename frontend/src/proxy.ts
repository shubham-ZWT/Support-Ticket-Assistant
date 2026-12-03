import { NextResponse, type NextRequest } from 'next/server';

/**
 * Sends visitors without a session cookie to the sign-in page before any panel page renders. This is only the first
 * gate (the cookie may be stale); the backend checks the real session on every API call.
 */
const PUBLIC = ['/login', '/forgot-password', '/reset-password', '/accept-invite'];

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return NextResponse.next();
  if (req.cookies.get('sta_session')?.value) return NextResponse.next();
  const url = req.nextUrl.clone();
  url.pathname = '/login';
  url.search = '';
  return NextResponse.redirect(url);
}

// API routes answer 401 themselves; static assets and Next internals are never gated.
export const config = { matcher: ['/((?!api/|_next/|favicon.ico).*)'] };
