import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';
import ipaddr from 'ipaddr.js';
import { env } from '../config/env';
import { HttpError } from '../lib/errors';

/**
 * Fetches a URL the way a server must when the URL comes from a customer:
 *
 * - only http(s) on ports 80/443;
 * - the hostname is resolved HERE and the connection is pinned to that exact address, so the check and the connection
 *   cannot disagree (DNS rebinding), and a private/loopback/link-local/metadata address is refused;
 * - redirects are followed by hand (each hop is checked again), at most MAX_REDIRECTS;
 * - the body is size-capped and the request has a deadline;
 * - gzip/deflate/brotli are decoded, and the cap applies to the DECODED size (so a zip bomb cannot slip through).
 */

export const MAX_REDIRECTS = 5;

export class FetchBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FetchBlockedError';
  }
}

export interface SafeResponse {
  url: string; // the final URL after redirects
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  redirects: number;
  ms: number;
}

export interface SafeFetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  headers?: Record<string, string>;
  accept?: string;
}

/** True for any address a customer-supplied URL must never reach. */
export function isForbiddenAddress(address: string): boolean {
  if (env.CRAWL_ALLOW_PRIVATE_HOSTS) return false;
  let ip: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    ip = ipaddr.process(address); // unwraps IPv4-mapped IPv6 (::ffff:10.0.0.1)
  } catch {
    return true;
  }
  return ip.range() !== 'unicast';
}

/** Throws FetchBlockedError unless the URL is something we are willing to request. */
export function assertAllowedUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchBlockedError(`"${raw.slice(0, 80)}" is not a valid URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new FetchBlockedError('Only http and https URLs can be fetched');
  if (url.username || url.password) throw new FetchBlockedError('URLs with credentials are not allowed');
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!env.CRAWL_ALLOW_PRIVATE_HOSTS && port !== 80 && port !== 443) throw new FetchBlockedError('Only ports 80 and 443 are allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && isForbiddenAddress(host)) throw new FetchBlockedError('That address is not allowed');
  if (!env.CRAWL_ALLOW_PRIVATE_HOSTS && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local'))) {
    throw new FetchBlockedError('That host is not allowed');
  }
  return url;
}

/** DNS lookup that refuses forbidden addresses; the connection then uses exactly the address that passed. */
const guardedLookup: typeof dnsLookup = ((hostname: string, options: unknown, callback: unknown) => {
  const cb = (typeof options === 'function' ? options : callback) as (err: Error | null, address?: string | { address: string; family: number }[], family?: number) => void;
  const opts = (typeof options === 'object' && options ? options : {}) as { all?: boolean; family?: number };
  dnsLookup(hostname, { all: true, family: opts.family ?? 0 }, (err, addresses) => {
    if (err) return cb(err);
    const ok = addresses.filter((a) => !isForbiddenAddress(a.address));
    if (ok.length === 0) return cb(new FetchBlockedError('That host resolves to an address that is not allowed'));
    if (opts.all) return cb(null, ok);
    return cb(null, ok[0]!.address, ok[0]!.family);
  });
}) as typeof dnsLookup;

function decode(body: Buffer, encoding: string | undefined, limit: number): Buffer {
  const enc = (encoding ?? '').toLowerCase();
  if (!enc || enc === 'identity') return body;
  const opts = { maxOutputLength: limit + 1 };
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return gunzipSync(body, opts);
    if (enc === 'deflate') return inflateSync(body, opts);
    if (enc === 'br') return brotliDecompressSync(body, opts);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new FetchBlockedError('The response is too large');
    throw e;
  }
  throw new FetchBlockedError(`Unsupported content encoding "${enc}"`);
}

function once(url: URL, opts: Required<Pick<SafeFetchOptions, 'maxBytes' | 'timeoutMs'>> & SafeFetchOptions): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request(
      url,
      {
        method: 'GET',
        lookup: guardedLookup,
        timeout: opts.timeoutMs,
        headers: {
          'user-agent': env.CRAWL_USER_AGENT,
          accept: opts.accept ?? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5',
          'accept-encoding': 'gzip, deflate, br',
          'accept-language': 'en',
          ...opts.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > opts.maxBytes) {
            req.destroy(new FetchBlockedError('The response is too large'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          try {
            const headers: Record<string, string> = {};
            for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : v;
            const raw = Buffer.concat(chunks);
            const body = res.statusCode && res.statusCode >= 300 && res.statusCode < 400 ? raw : decode(raw, headers['content-encoding'], opts.maxBytes);
            resolve({ status: res.statusCode ?? 0, headers, body });
          } catch (e) {
            reject(e);
          }
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error(`Timed out after ${opts.timeoutMs}ms`)));
    req.on('error', reject);
    req.end();
  });
}

export async function safeFetch(rawUrl: string, options: SafeFetchOptions = {}): Promise<SafeResponse> {
  const opts = { maxBytes: options.maxBytes ?? env.CRAWL_MAX_PAGE_BYTES, timeoutMs: options.timeoutMs ?? 20_000, headers: options.headers, accept: options.accept };
  const started = Date.now();
  let url = assertAllowedUrl(rawUrl);
  for (let hop = 0; ; hop++) {
    const res = await once(url, opts);
    const location = res.headers.location;
    if (res.status >= 300 && res.status < 400 && location) {
      if (hop >= MAX_REDIRECTS) throw new FetchBlockedError('Too many redirects');
      url = assertAllowedUrl(new URL(location, url).toString());
      continue;
    }
    return { url: url.toString(), status: res.status, headers: res.headers, body: res.body, redirects: hop, ms: Date.now() - started };
  }
}

/** Maps a thrown fetch error to a short message that is safe to show a person. */
export function describeFetchError(e: unknown): string {
  if (e instanceof FetchBlockedError) return e.message;
  if (e instanceof HttpError) return e.message;
  const err = e as NodeJS.ErrnoException;
  if (err.code === 'ENOTFOUND') return 'The domain could not be found';
  if (err.code === 'ECONNREFUSED') return 'The server refused the connection';
  if (err.code === 'ECONNRESET') return 'The connection was reset';
  if (err.code === 'CERT_HAS_EXPIRED' || /certificate/i.test(err.message ?? '')) return 'The site has an invalid or expired certificate';
  return (err.message ?? 'Request failed').slice(0, 200);
}
