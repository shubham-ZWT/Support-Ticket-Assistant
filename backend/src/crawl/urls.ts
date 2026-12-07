/** Parameters that identify a visit, not a page. */
const TRACKING = /^(utm_[a-z]+|fbclid|gclid|msclkid|mc_cid|mc_eid|_ga|ref|source)$/i;

/**
 * One stable form of a URL, so the same page reached two ways is stored once:
 * lower-case host, no #fragment, no tracking parameters, default ports dropped, no trailing "?".
 */
export function normalizeUrl(raw: string): string {
  const u = new URL(raw);
  u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  for (const key of Array.from(u.searchParams.keys())) if (TRACKING.test(key)) u.searchParams.delete(key);
  if ((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) u.port = '';
  return u.toString().replace(/\?$/, '');
}

/** A simple glob over the URL path: `*` matches anything. `/tag/*` excludes everything under /tag/. */
export function globToRegExp(glob: string): RegExp {
  const g = glob.trim();
  const body = g.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${body}$`, 'i');
}

export function matchesAny(url: string, globs: RegExp[]): boolean {
  if (!globs.length) return false;
  const u = new URL(url);
  const target = u.pathname + u.search;
  return globs.some((re) => re.test(target) || re.test(url));
}
