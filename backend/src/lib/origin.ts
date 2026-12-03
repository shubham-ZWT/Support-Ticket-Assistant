/**
 * Allowed-origin handling for browser keys.
 *
 * An entry is `scheme://host[:port]` (no path), optionally with a leading `*.` wildcard for subdomains
 * (`https://*.webflow.io`). The wildcard matches one or more subdomain labels, never the bare domain itself.
 */
const ENTRY = /^https?:\/\/(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;

/** Lower-cases and strips a trailing slash. Returns null when the entry is not a valid origin pattern. */
export function normalizeOrigin(input: string): string | null {
  const v = input.trim().toLowerCase().replace(/\/+$/, '');
  return ENTRY.test(v) ? v : null;
}

export function originAllowed(origin: string, allowed: string[]): boolean {
  const o = origin.trim().toLowerCase();
  return allowed.some((entry) => {
    if (!entry.includes('*.')) return entry === o;
    const [scheme, rest] = entry.split('://');
    const suffix = rest!.slice(1); // ".webflow.io" (keeps any :port)
    if (!o.startsWith(`${scheme}://`)) return false;
    const host = o.slice(scheme!.length + 3);
    return host.length > suffix.length && host.endsWith(suffix);
  });
}
