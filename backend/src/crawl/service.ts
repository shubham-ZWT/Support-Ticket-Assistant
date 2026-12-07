import { Prisma } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { withTenant } from '../db/tenantContext';
import { chunkMarkdown } from '../ingest/chunker';
import { badRequest, conflict, notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { extractPage } from './extract';
import { checkRobots } from './robots';
import { assertAllowedUrl, describeFetchError, FetchBlockedError, safeFetch } from './safeFetch';
import { discoverSitemaps, fetchSitemap, hostKey, kindFromSitemapUrl, listSitemapUrls, sameSite } from './sitemap';
import { globToRegExp, matchesAny, normalizeUrl } from './urls';

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export type SelectionMode = 'all' | 'only' | 'except';

/** What the tenant ticked for one sub-sitemap. `all`: every URL. `only`: just `urls`. `except`: everything but `urls`. */
export interface SitemapSelection {
  sitemap: string;
  mode: SelectionMode;
  urls?: string[];
}

export interface RunEstimate {
  pages: number;
  byKind: Record<string, number>;
  estChunks: number;
  chunksPerSec: number;
  rateSource: 'measured' | 'default';
  /** Minutes: the slower of fetching and embedding (they overlap). */
  estMinutes: number;
}

const DEFAULT_CHUNKS_PER_PAGE = 8;
const DEFAULT_CHUNKS_PER_SEC = 1.5;

// ---------------------------------------------------------------------------
// Discovery / listing / preview
// ---------------------------------------------------------------------------

export async function discover(tenantId: string, rootUrl: string) {
  const t0 = Date.now();
  const result = await discoverSitemaps(rootUrl);
  const pages = result.sitemaps.reduce((n, s) => n + (s.urlCount ?? 0), 0);
  logger.info(
    { event: 'crawl_discover', tenantId, host: result.host, sitemaps: result.sitemaps.length, pages, failed: result.sitemaps.filter((s) => s.error).length, ms: Date.now() - t0 },
    `discovered ${result.sitemaps.length} sitemap(s) with ${pages} page(s) on ${result.host} in ${Date.now() - t0}ms`,
  );
  return result;
}

export { listSitemapUrls };

export interface PagePreview {
  url: string;
  finalUrl: string;
  status: number;
  title: string;
  description: string | null;
  words: number;
  method: string;
  noindex: boolean;
  chunkCount: number;
  tokens: number;
  fetchMs: number;
  extractMs: number;
  willBeSkipped: string | null;
  markdown: string;
  chunks: { ordinal: number; headingPath: string; tokens: number; text: string }[];
}

/** Fetch one page and show exactly what would be indexed, without storing or embedding anything. */
export async function previewPage(url: string, rootUrl?: string): Promise<PagePreview> {
  const target = assertAllowedUrl(url);
  if (rootUrl && !sameSite(target.toString(), rootUrl)) throw badRequest('That page is not on the same site as the sitemap');

  const robots = await checkRobots(target);
  if (robots.unavailable) throw badRequest("The site's robots.txt could not be read right now. Try again in a moment.");
  if (!robots.allowed) throw badRequest('This page is blocked for crawlers by the site\'s robots.txt');

  let res;
  try {
    res = await safeFetch(target.toString());
  } catch (e) {
    throw badRequest(describeFetchError(e));
  }
  if (res.status >= 400) throw badRequest(`The site answered ${res.status} for that page`);
  const type = res.headers['content-type'] ?? '';
  if (!/html|xml/i.test(type)) throw badRequest(`That is not a web page (${type || 'unknown type'})`);

  const t = Date.now();
  const page = extractPage(res.body.toString('utf8'), res.url);
  const extractMs = Date.now() - t;
  const chunks = chunkMarkdown(page.markdown, page.title);

  const willBeSkipped = page.noindex
    ? 'The page asks not to be indexed (noindex)'
    : page.wordCount < env.CRAWL_MIN_WORDS
      ? `Too little text (${page.wordCount} words; the minimum is ${env.CRAWL_MIN_WORDS})`
      : null;

  return {
    url: target.toString(),
    finalUrl: res.url,
    status: res.status,
    title: page.title,
    description: page.description,
    words: page.wordCount,
    method: page.method,
    noindex: page.noindex,
    chunkCount: chunks.length,
    tokens: chunks.reduce((n, c) => n + c.tokenCount, 0),
    fetchMs: res.ms,
    extractMs,
    willBeSkipped,
    markdown: page.markdown.length > 8000 ? `${page.markdown.slice(0, 8000)}\n\n…` : page.markdown,
    chunks: chunks.slice(0, 12).map((c) => ({ ordinal: c.ordinal, headingPath: c.headingPath, tokens: c.tokenCount, text: c.text.length > 500 ? `${c.text.slice(0, 500)}…` : c.text })),
  };
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

export interface PlannedUrl {
  url: string;
  sitemapUrl: string;
  kind: string;
  lastmod: Date | null;
}

/** Turns the tenant's ticks into the concrete list of pages to crawl. */
export async function planUrls(rootUrl: string, selection: SitemapSelection[], exclude: string[]): Promise<PlannedUrl[]> {
  const root = assertAllowedUrl(rootUrl);
  const globs = exclude.map(globToRegExp);
  const seen = new Set<string>();
  const out: PlannedUrl[] = [];

  for (const sel of selection) {
    if (!sameSite(sel.sitemap, root.toString())) throw badRequest(`${sel.sitemap} is not on the same site as ${root.hostname}`);
    const parsed = await fetchSitemap(sel.sitemap);
    if (parsed.type !== 'urlset') throw badRequest(`${sel.sitemap} lists other sitemaps, not pages`);
    const listed = new Set((sel.urls ?? []).map((u) => normalizeUrl(u)));
    const kind = kindFromSitemapUrl(sel.sitemap);

    for (const e of parsed.entries) {
      let url: string;
      try {
        url = normalizeUrl(e.loc);
        assertAllowedUrl(url);
      } catch {
        continue; // a malformed or forbidden entry is dropped, not fatal
      }
      if (!sameSite(url, root.toString())) continue; // a sitemap may only list its own site
      const picked = sel.mode === 'all' ? true : sel.mode === 'only' ? listed.has(url) : !listed.has(url);
      if (!picked || matchesAny(url, globs) || seen.has(url)) continue;
      seen.add(url);
      const lm = e.lastmod ? new Date(e.lastmod) : null;
      out.push({ url, sitemapUrl: sel.sitemap, kind, lastmod: lm && !Number.isNaN(lm.getTime()) ? lm : null });
      if (out.length > env.CRAWL_MAX_URLS_PER_RUN) throw badRequest(`A crawl can hold at most ${env.CRAWL_MAX_URLS_PER_RUN} pages. Untick some sitemaps or add exclusions.`);
    }
  }
  return out;
}

/** Recent measured speed and page size, so the estimate reflects this machine and this site and not a guess. */
async function measuredRates(tenantId: string): Promise<{ chunksPerSec: number; chunksPerPage: number; source: 'measured' | 'default' }> {
  const rows = await prisma.$queryRaw<{ rate: number | null; per_page: number | null }[]>`
    SELECT
      (SELECT AVG((stats->>'chunksPerSec')::float8) FROM (
         SELECT stats FROM ingestion_jobs WHERE tenant_id = ${tenantId}::uuid AND status = 'ready' AND stats ? 'chunksPerSec' ORDER BY created_at DESC LIMIT 20) j) AS rate,
      (SELECT AVG(n)::float8 FROM (
         SELECT count(c.id) AS n FROM kb_documents d JOIN kb_chunks c ON c.document_id = d.id
         WHERE d.tenant_id = ${tenantId}::uuid AND d.url IS NOT NULL GROUP BY d.id LIMIT 200) p) AS per_page`;
  const r = rows[0];
  const crawlRate = await prisma.$queryRaw<{ rate: number | null }[]>`
    SELECT AVG(NULLIF((stats->>'embedChunksPerSec')::float8, 0)) AS rate FROM (
      SELECT stats FROM crawl_runs WHERE tenant_id = ${tenantId}::uuid AND stats ? 'embedChunksPerSec' ORDER BY created_at DESC LIMIT 5) s`;
  const rate = crawlRate[0]?.rate ?? r?.rate ?? null;
  return { chunksPerSec: rate && rate > 0 ? rate : DEFAULT_CHUNKS_PER_SEC, chunksPerPage: r?.per_page && r.per_page > 0 ? r.per_page : DEFAULT_CHUNKS_PER_PAGE, source: rate && rate > 0 ? 'measured' : 'default' };
}

export function estimateRun(planned: PlannedUrl[], rates: { chunksPerSec: number; chunksPerPage: number; source: 'measured' | 'default' }): RunEstimate {
  const byKind: Record<string, number> = {};
  for (const p of planned) byKind[p.kind] = (byKind[p.kind] ?? 0) + 1;
  const estChunks = Math.round(planned.length * rates.chunksPerPage);
  const embedSec = estChunks / rates.chunksPerSec;
  const fetchSec = planned.length / env.CRAWL_REQUESTS_PER_SECOND;
  return { pages: planned.length, byKind, estChunks, chunksPerSec: Number(rates.chunksPerSec.toFixed(2)), rateSource: rates.source, estMinutes: Math.max(1, Math.round(Math.max(embedSec, fetchSec) / 60)) };
}

export interface CreateRunInput {
  rootUrl: string;
  selection: SitemapSelection[];
  exclude: string[];
  dryRun: boolean;
}

export async function createRun(tenantId: string, input: CreateRunInput) {
  const root = assertAllowedUrl(input.rootUrl);
  if (!input.selection.length) throw badRequest('Tick at least one sitemap');

  const planned = await planUrls(root.toString(), input.selection, input.exclude);
  if (!planned.length) throw badRequest('Nothing to crawl: the selection and exclusions leave no pages');
  const estimate = estimateRun(planned, await measuredRates(tenantId));
  if (input.dryRun) return { dryRun: true as const, estimate };

  const sourceName = hostKey(root.toString());
  const source = await withTenant(tenantId, async (tx) => {
    const found = await tx.kbSource.findFirst({ where: { tenantId, type: 'sitemap', name: sourceName } });
    const config = { rootUrl: root.toString(), host: root.hostname, selection: input.selection, exclude: input.exclude } as unknown as Prisma.InputJsonValue;
    return found
      ? tx.kbSource.update({ where: { id: found.id }, data: { config } })
      : tx.kbSource.create({ data: { tenantId, type: 'sitemap', name: sourceName, config } });
  });

  const active = await prisma.crawlRun.findFirst({ where: { tenantId, sourceId: source.id, status: 'running' } });
  if (active) throw conflict('A crawl of this website is already running. Wait for it to finish or cancel it first.');

  const run = await prisma.crawlRun.create({
    data: {
      tenantId,
      sourceId: source.id,
      status: 'running',
      selection: input.selection as unknown as Prisma.InputJsonValue,
      exclude: input.exclude as unknown as Prisma.InputJsonValue,
      total: planned.length,
      estimate: estimate as unknown as Prisma.InputJsonValue,
    },
  });

  const BATCH = 500;
  for (let i = 0; i < planned.length; i += BATCH) {
    await withTenant(tenantId, (tx) =>
      tx.crawlItem.createMany({
        data: planned.slice(i, i + BATCH).map((p, k) => ({ tenantId, runId: run.id, seq: i + k, url: p.url, sitemapUrl: p.sitemapUrl, kind: p.kind, lastmod: p.lastmod })),
        skipDuplicates: true,
      }),
    );
  }

  logger.info(
    { event: 'crawl_run_created', tenantId, runId: run.id, host: root.hostname, pages: planned.length, byKind: estimate.byKind, estChunks: estimate.estChunks, estMinutes: estimate.estMinutes },
    `crawl started: ${planned.length} page(s) on ${root.hostname}, about ${estimate.estMinutes} min`,
  );
  return { dryRun: false as const, runId: run.id, estimate };
}

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------

const STATES = ['pending', 'fetching', 'extracted', 'embedding', 'done', 'unchanged', 'skipped', 'failed'] as const;
export type ItemState = (typeof STATES)[number];

async function stateCounts(tenantId: string, runId: string): Promise<Record<ItemState, number>> {
  const rows = await withTenant(tenantId, (tx) => tx.crawlItem.groupBy({ by: ['state'], where: { runId }, _count: { _all: true } }));
  const counts = Object.fromEntries(STATES.map((s) => [s, 0])) as Record<ItemState, number>;
  for (const r of rows) if (r.state in counts) counts[r.state as ItemState] = r._count._all;
  return counts;
}

function describeRun(run: { id: string; status: string; total: number; createdAt: Date; finishedAt: Date | null; estimate: unknown; stats: unknown }, counts: Record<ItemState, number>) {
  const finished = counts.done + counts.unchanged + counts.skipped + counts.failed;
  const inFlight = run.total - finished;
  const elapsedMs = (run.finishedAt ?? new Date()).getTime() - run.createdAt.getTime();
  // ETA from this run's own pace once it has some, otherwise the estimate made at the start.
  let etaMinutes: number | null = null;
  if (run.status === 'running' && inFlight > 0) {
    if (finished >= 5 && elapsedMs > 20_000) etaMinutes = Math.max(1, Math.round((inFlight / (finished / (elapsedMs / 1000))) / 60));
    else etaMinutes = (run.estimate as { estMinutes?: number } | null)?.estMinutes ?? null;
  }
  return {
    id: run.id,
    status: run.status,
    total: run.total,
    finished,
    percent: run.total ? Math.round((finished / run.total) * 100) : 100,
    counts,
    createdAt: run.createdAt,
    finishedAt: run.finishedAt,
    elapsedSeconds: Math.round(elapsedMs / 1000),
    etaMinutes,
    estimate: run.estimate,
    stats: run.stats,
  };
}

export async function getRun(tenantId: string, runId: string) {
  const run = await prisma.crawlRun.findFirst({ where: { id: runId, tenantId } });
  if (!run) throw notFound('Crawl not found');
  return describeRun(run, await stateCounts(tenantId, runId));
}

export async function listRuns(tenantId: string, limit = 10) {
  const runs = await prisma.crawlRun.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: limit });
  // Sources are tenant-isolated (row-level security), so their names are read inside the tenant context. Joining to
  // them from crawl_runs, which has no isolation of its own, would come back empty.
  const sources = await withTenant(tenantId, (tx) => tx.kbSource.findMany({ where: { id: { in: [...new Set(runs.map((r) => r.sourceId))] } }, select: { id: true, name: true } }));
  const names = new Map(sources.map((s) => [s.id, s.name]));
  return Promise.all(runs.map(async (r) => ({ ...describeRun(r, await stateCounts(tenantId, r.id)), site: names.get(r.sourceId) ?? 'Website' })));
}

export async function listItems(tenantId: string, runId: string, opts: { state?: ItemState; offset: number; limit: number }) {
  const run = await prisma.crawlRun.findFirst({ where: { id: runId, tenantId }, select: { id: true } });
  if (!run) throw notFound('Crawl not found');
  const where: Prisma.CrawlItemWhereInput = { runId, ...(opts.state ? { state: opts.state } : {}) };
  return withTenant(tenantId, async (tx) => {
    const [total, items] = await Promise.all([
      tx.crawlItem.count({ where }),
      tx.crawlItem.findMany({
        where,
        orderBy: { seq: 'asc' },
        skip: opts.offset,
        take: opts.limit,
        select: { id: true, url: true, kind: true, state: true, attempts: true, error: true, httpStatus: true, title: true, wordCount: true, chunks: true, stats: true, updatedAt: true },
      }),
    ]);
    return { total, offset: opts.offset, items };
  });
}

export async function retryFailed(tenantId: string, runId: string) {
  const run = await prisma.crawlRun.findFirst({ where: { id: runId, tenantId } });
  if (!run) throw notFound('Crawl not found');
  if (run.status === 'cancelled') throw conflict('This crawl was cancelled. Start a new one.');
  const res = await withTenant(tenantId, (tx) =>
    tx.crawlItem.updateMany({ where: { runId, state: 'failed' }, data: { state: 'pending', attempts: 0, error: null, notBefore: null, lockedAt: null } }),
  );
  if (res.count > 0) await prisma.crawlRun.update({ where: { id: runId }, data: { status: 'running', finishedAt: null } });
  return { retried: res.count };
}

export async function cancelRun(tenantId: string, runId: string) {
  const run = await prisma.crawlRun.findFirst({ where: { id: runId, tenantId } });
  if (!run) throw notFound('Crawl not found');
  if (run.status !== 'running') return { cancelled: false };
  await prisma.crawlRun.update({ where: { id: runId }, data: { status: 'cancelled', finishedAt: new Date() } });
  await withTenant(tenantId, (tx) =>
    tx.crawlItem.updateMany({ where: { runId, state: { in: ['pending', 'extracted'] } }, data: { state: 'skipped', error: 'Cancelled' } }),
  );
  return { cancelled: true };
}

/** The saved selection for this tenant's website (what they ticked last time), if any. */
export async function getSavedSource(tenantId: string) {
  const sources = await withTenant(tenantId, (tx) => tx.kbSource.findMany({ where: { type: 'sitemap' }, orderBy: { createdAt: 'desc' } }));
  return sources.map((s) => ({ id: s.id, name: s.name, config: s.config, lastSyncAt: s.lastSyncAt }));
}

export { FetchBlockedError };
