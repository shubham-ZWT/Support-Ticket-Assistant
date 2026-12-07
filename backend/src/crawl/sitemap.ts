import { XMLParser } from 'fast-xml-parser';
import { gunzipSync } from 'node:zlib';
import { badRequest } from '../lib/errors';
import { logger } from '../lib/logger';
import { assertAllowedUrl, describeFetchError, safeFetch } from './safeFetch';

/** The sitemap protocol allows 50,000 URLs and 50 MB per file. We apply the same ceilings. */
const MAX_URLS_PER_SITEMAP = 50_000;
const MAX_SITEMAP_BYTES = 50 * 1024 * 1024;
const MAX_CHILD_SITEMAPS = 200;
const MAX_DEPTH = 3; // index -> index -> sitemap is already unusual
const COUNT_CONCURRENCY = 4;

export interface SitemapEntry {
  loc: string;
  lastmod: string | null;
}

export interface ParsedSitemap {
  type: 'index' | 'urlset';
  entries: SitemapEntry[];
}

export interface DiscoveredSitemap {
  /** The sitemap file. */
  url: string;
  kind: string;
  lastmod: string | null;
  /** URLs in it. Null when it could not be read. */
  urlCount: number | null;
  error?: string;
}

const parser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  processEntities: false, // we only need the five predefined entities, decoded below; this also blocks entity-expansion tricks
  trimValues: true,
  parseTagValue: false,
});

const decodeEntities = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

const asArray = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

export function parseSitemapXml(xml: string): ParsedSitemap {
  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(xml) as Record<string, unknown>;
  } catch {
    throw badRequest('That is not a valid XML sitemap');
  }
  const toEntries = (nodes: unknown): SitemapEntry[] =>
    asArray(nodes as { loc?: string; lastmod?: string }[] | { loc?: string; lastmod?: string } | undefined)
      .map((n) => ({ loc: typeof n?.loc === 'string' ? decodeEntities(n.loc.trim()) : '', lastmod: typeof n?.lastmod === 'string' ? n.lastmod.trim() : null }))
      .filter((e) => e.loc);

  const index = doc.sitemapindex as { sitemap?: unknown } | undefined;
  if (index) return { type: 'index', entries: toEntries(index.sitemap).slice(0, MAX_CHILD_SITEMAPS) };
  const urlset = doc.urlset as { url?: unknown } | undefined;
  if (urlset) return { type: 'urlset', entries: toEntries(urlset.url).slice(0, MAX_URLS_PER_SITEMAP) };
  throw badRequest('That file is not a sitemap (no <sitemapindex> or <urlset>)');
}

/** www and non-www are the same site for our purposes; anything else is a different site. */
export const hostKey = (urlOrHost: string) => {
  const host = urlOrHost.includes('/') ? new URL(urlOrHost).hostname : urlOrHost;
  return host.toLowerCase().replace(/^www\./, '');
};

export function sameSite(a: string, b: string): boolean {
  try {
    return hostKey(a) === hostKey(b);
  } catch {
    return false;
  }
}

/** `case_studies-sitemap.xml` -> case_studies, `wp-sitemap-posts-post-1.xml` -> post. Falls back to "page". */
export function kindFromSitemapUrl(sitemapUrl: string): string {
  let path = '';
  try {
    path = new URL(sitemapUrl).pathname;
  } catch {
    return 'page';
  }
  const file = path.split('/').pop() ?? '';
  const core = file.match(/^wp-sitemap-posts-([a-z0-9_-]+?)-\d+\.xml/i);
  if (core) return core[1]!.toLowerCase();
  const yoast = file.match(/^([a-z0-9_-]+?)-sitemap\d*\.xml/i);
  if (yoast) return yoast[1]!.toLowerCase();
  return 'page';
}

// A small cache so paging through a big sitemap, then creating a run, does not re-download it each time.
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX = 20;
const cache = new Map<string, { at: number; value: ParsedSitemap }>();

export async function fetchSitemap(url: string, opts: { useCache?: boolean } = {}): Promise<ParsedSitemap> {
  const hit = cache.get(url);
  if (opts.useCache !== false && hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

  assertAllowedUrl(url);
  const res = await safeFetch(url, { maxBytes: MAX_SITEMAP_BYTES, timeoutMs: 30_000, accept: 'application/xml,text/xml,*/*;q=0.5' });
  if (res.status === 404 || res.status === 410) throw badRequest('No sitemap was found at that address');
  if (res.status >= 400) throw badRequest(`The site answered ${res.status} for that sitemap`);

  let body = res.body;
  if (body.length > 2 && body[0] === 0x1f && body[1] === 0x8b) {
    try {
      body = gunzipSync(body, { maxOutputLength: MAX_SITEMAP_BYTES });
    } catch {
      throw badRequest('The compressed sitemap could not be read');
    }
  }
  const parsed = parseSitemapXml(body.toString('utf8'));

  cache.set(url, { at: Date.now(), value: parsed });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  return parsed;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        out[i] = await fn(items[i] as T);
      }
    }),
  );
  return out;
}

/**
 * Reads the address the tenant typed. A sitemap index becomes one row per child sitemap (with its URL count);
 * a plain sitemap becomes a single row. Children on another site are ignored: a sitemap may only list its own site.
 */
export async function discoverSitemaps(rootUrl: string): Promise<{ rootUrl: string; host: string; sitemaps: DiscoveredSitemap[] }> {
  const root = assertAllowedUrl(rootUrl);
  const rootParsed = await fetchSitemap(root.toString(), { useCache: false });

  if (rootParsed.type === 'urlset') {
    const url = root.toString();
    return { rootUrl: url, host: root.hostname, sitemaps: [{ url, kind: kindFromSitemapUrl(url), lastmod: null, urlCount: rootParsed.entries.length }] };
  }

  const sitemaps: DiscoveredSitemap[] = [];
  let level = rootParsed.entries.filter((e) => sameSite(e.loc, root.toString())).map((e) => ({ url: e.loc, lastmod: e.lastmod }));
  for (let depth = 1; depth < MAX_DEPTH && level.length && sitemaps.length < MAX_CHILD_SITEMAPS; depth++) {
    const next: { url: string; lastmod: string | null }[] = [];
    const results = await mapLimit(level, COUNT_CONCURRENCY, async (child): Promise<DiscoveredSitemap | null> => {
      const base = { url: child.url, kind: kindFromSitemapUrl(child.url), lastmod: child.lastmod };
      try {
        const parsed = await fetchSitemap(child.url);
        if (parsed.type === 'index') {
          next.push(...parsed.entries.filter((e) => sameSite(e.loc, root.toString())).map((e) => ({ url: e.loc, lastmod: e.lastmod })));
          return null;
        }
        return { ...base, urlCount: parsed.entries.length };
      } catch (e) {
        logger.warn({ sitemap: child.url, err: (e as Error).message }, 'could not read a child sitemap');
        return { ...base, urlCount: null, error: describeFetchError(e) };
      }
    });
    for (const r of results) if (r) sitemaps.push(r);
    level = next;
  }

  return { rootUrl: root.toString(), host: root.hostname, sitemaps: sitemaps.slice(0, MAX_CHILD_SITEMAPS) };
}

export interface SitemapUrlPage {
  total: number;
  offset: number;
  urls: SitemapEntry[];
}

/** One page of a sitemap's URLs, optionally filtered by a text match (case-insensitive, on the URL). */
export async function listSitemapUrls(sitemapUrl: string, rootUrl: string, opts: { offset: number; limit: number; q?: string }): Promise<SitemapUrlPage> {
  if (!sameSite(sitemapUrl, rootUrl)) throw badRequest('That sitemap is not on the same site');
  const parsed = await fetchSitemap(sitemapUrl);
  if (parsed.type !== 'urlset') throw badRequest('That sitemap lists other sitemaps, not pages');
  const q = opts.q?.trim().toLowerCase();
  const all = q ? parsed.entries.filter((e) => e.loc.toLowerCase().includes(q)) : parsed.entries;
  return { total: all.length, offset: opts.offset, urls: all.slice(opts.offset, opts.offset + opts.limit) };
}
