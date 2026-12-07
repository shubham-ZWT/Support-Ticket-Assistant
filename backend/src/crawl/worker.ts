import type { CrawlRun, Prisma } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { withTenant } from '../db/tenantContext';
import { chunkMarkdown } from '../ingest/chunker';
import { CHUNKER_VERSION } from '../ingest/types';
import { sha256 } from '../lib/crypto';
import { logger } from '../lib/logger';
import { getEmbeddingProvider } from '../llm/embeddings';
import { recordEmbeddingUsage } from '../usage/collector';
import { extractPage } from './extract';
import { checkRobots } from './robots';
import { describeFetchError, safeFetch } from './safeFetch';
import { sameSite } from './sitemap';
import { storeWebDocument } from './store';
import { normalizeUrl } from './urls';

/**
 * The crawl worker. The queue is the `crawl_items` table, so a restart resumes where it stopped.
 *
 * Two independent loops:
 *  - FETCH: claim pending pages, fetch politely (per-host rate limit, robots.txt), extract clean Markdown, store it.
 *  - EMBED: claim extracted pages, chunk, embed in pooled batches, write document + chunks atomically.
 * Fetching runs ahead of embedding (up to a backlog), because the embedding model is the slow part.
 */

const POLL_MS = 1500;
const BUSY_POLL_MS = 150;
const STALE_LOCK_MS = 10 * 60_000;
const MAX_FETCH_ATTEMPTS = 3;
const MAX_EMBED_ATTEMPTS = 4;
const EXTRACTED_BACKLOG = 40;
const EMBED_ITEMS_PER_BATCH = 6;
const MAX_CHUNKS_PER_DOCUMENT = 2000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Claimed {
  id: string;
  url: string;
  sitemapUrl: string;
  kind: string | null;
  lastmod: Date | null;
  attempts: number;
  title: string | null;
  description: string | null;
  content: string | null;
  stats: Record<string, unknown> | null;
}

// ---------------------------------------------------------------------------
// Claiming (FOR UPDATE SKIP LOCKED: several workers could run without taking the same page)
// ---------------------------------------------------------------------------

function claim(tenantId: string, runId: string, from: 'pending' | 'extracted', to: 'fetching' | 'embedding', limit: number): Promise<Claimed[]> {
  const bump = from === 'pending' ? 1 : 0;
  return withTenant(tenantId, (tx) =>
    // MATERIALIZED matters: with a plain `id IN (SELECT ... LIMIT n FOR UPDATE SKIP LOCKED)` the planner may run the
    // subquery again for each row and update MORE than n rows (found by testing: 12 pages claimed when 3 were asked for).
    tx.$queryRaw<Claimed[]>`
      WITH picked AS MATERIALIZED (
        SELECT id FROM crawl_items
        WHERE run_id = ${runId}::uuid AND state = ${from} AND (not_before IS NULL OR not_before <= now())
        ORDER BY seq LIMIT ${limit}::int FOR UPDATE SKIP LOCKED)
      UPDATE crawl_items c SET state = ${to}, locked_at = now(), attempts = c.attempts + ${bump}::int, updated_at = now()
      FROM picked WHERE c.id = picked.id
      RETURNING c.id::text, c.url, c.sitemap_url AS "sitemapUrl", c.kind, c.lastmod, c.attempts, c.title, c.description, c.content, c.stats`,
  );
}

const setItem = (tenantId: string, id: string, data: Prisma.CrawlItemUpdateInput) =>
  withTenant(tenantId, (tx) => tx.crawlItem.update({ where: { id }, data: { ...data, lockedAt: null } }));

const pathOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
};

// ---------------------------------------------------------------------------
// Politeness: at most one request per interval to the same host
// ---------------------------------------------------------------------------

const hostNext = new Map<string, number>();
async function paceHost(host: string, intervalMs: number) {
  const now = Date.now();
  const at = Math.max(now, hostNext.get(host) ?? 0);
  hostNext.set(host, at + intervalMs);
  if (at > now) await sleep(at - now);
}

// ---------------------------------------------------------------------------
// FETCH
// ---------------------------------------------------------------------------

async function retryLater(run: CrawlRun, item: Claimed, reason: string, delaySec: number, fields: Prisma.CrawlItemUpdateInput = {}) {
  if (item.attempts >= MAX_FETCH_ATTEMPTS) {
    await setItem(run.tenantId, item.id, { ...fields, state: 'failed', error: `${reason} (gave up after ${item.attempts} attempts)` });
    return 'failed' as const;
  }
  await setItem(run.tenantId, item.id, { ...fields, state: 'pending', error: reason, notBefore: new Date(Date.now() + delaySec * 1000) });
  return 'retry' as const;
}

async function processFetch(run: CrawlRun, item: Claimed) {
  const started = Date.now();
  const log = (outcome: string, extra: Record<string, unknown> = {}, msg?: string) =>
    logger.info(
      { event: 'crawl_item', tenantId: run.tenantId, runId: run.id, url: item.url, outcome, attempt: item.attempts, ms: Date.now() - started, ...extra },
      msg ?? `crawl ${outcome}: ${pathOf(item.url)} (${Date.now() - started}ms)`,
    );

  try {
    if (item.attempts > MAX_FETCH_ATTEMPTS) {
      await setItem(run.tenantId, item.id, { state: 'failed', error: 'Gave up after repeated interruptions' });
      return log('failed', { error: 'interrupted' });
    }

    const url = new URL(item.url);
    const robots = await checkRobots(url);
    if (robots.unavailable) {
      const r = await retryLater(run, item, "The site's robots.txt could not be read", 120);
      return log(r, { error: 'robots_unavailable' });
    }
    if (!robots.allowed) {
      await setItem(run.tenantId, item.id, { state: 'skipped', error: "Blocked by the site's robots.txt" });
      return log('skipped', { reason: 'robots' });
    }

    const interval = Math.max(1000 / env.CRAWL_REQUESTS_PER_SECOND, (robots.crawlDelaySec ?? 0) * 1000);
    await paceHost(url.hostname, interval);

    let res;
    try {
      res = await safeFetch(item.url);
    } catch (e) {
      const msg = describeFetchError(e);
      // A blocked address or oversized page will not improve on retry; network trouble might.
      const permanent = /not allowed|too large|Only http|Only ports|credentials/i.test(msg);
      if (permanent) {
        await setItem(run.tenantId, item.id, { state: 'failed', error: msg });
        return log('failed', { error: msg });
      }
      const r = await retryLater(run, item, msg, 30 * item.attempts * item.attempts);
      return log(r, { error: msg });
    }

    const fetchMs = res.ms;
    if (res.status === 404 || res.status === 410) {
      await setItem(run.tenantId, item.id, { state: 'failed', httpStatus: res.status, error: `Page not found (${res.status})` });
      return log('failed', { status: res.status });
    }
    if (res.status === 401 || res.status === 403) {
      await setItem(run.tenantId, item.id, { state: 'failed', httpStatus: res.status, error: `The site blocked the crawler (${res.status}). Ask the site owner to allow "${env.CRAWL_USER_AGENT.split(/[\/\s]/)[0]}".` });
      return log('failed', { status: res.status });
    }
    if (res.status === 429 || res.status >= 500) {
      const wait = Math.min(300, Number(res.headers['retry-after']) || 30 * item.attempts * item.attempts);
      const r = await retryLater(run, item, `The site answered ${res.status}`, wait, { httpStatus: res.status });
      return log(r, { status: res.status });
    }
    if (res.status >= 400 || res.status < 200) {
      await setItem(run.tenantId, item.id, { state: 'failed', httpStatus: res.status, error: `The site answered ${res.status}` });
      return log('failed', { status: res.status });
    }
    if (!sameSite(res.url, item.url)) {
      await setItem(run.tenantId, item.id, { state: 'skipped', httpStatus: res.status, error: 'Redirects to another website' });
      return log('skipped', { reason: 'offsite_redirect' });
    }
    const type = res.headers['content-type'] ?? '';
    if (!/html|xml/i.test(type)) {
      await setItem(run.tenantId, item.id, { state: 'skipped', httpStatus: res.status, error: `Not a web page (${type || 'unknown type'})` });
      return log('skipped', { reason: 'not_html', type });
    }

    const t = Date.now();
    const page = extractPage(res.body.toString('utf8'), res.url);
    const extractMs = Date.now() - t;
    const baseStats = { fetchMs, extractMs, bytes: res.body.length, method: page.method, redirects: res.redirects };

    if (page.noindex) {
      await setItem(run.tenantId, item.id, { state: 'skipped', httpStatus: res.status, title: page.title, wordCount: page.wordCount, error: 'The page asks not to be indexed (noindex)', stats: baseStats });
      return log('skipped', { reason: 'noindex' });
    }
    if (page.wordCount < env.CRAWL_MIN_WORDS) {
      await setItem(run.tenantId, item.id, { state: 'skipped', httpStatus: res.status, title: page.title, wordCount: page.wordCount, error: `Too little text (${page.wordCount} words)`, stats: baseStats });
      return log('skipped', { reason: 'thin', words: page.wordCount });
    }

    // The page's identity is its canonical address when that is on the same site, otherwise the address we reached.
    let canonical: string | null = null;
    try {
      if (page.canonicalUrl) {
        const abs = new URL(page.canonicalUrl, res.url).toString();
        if (sameSite(abs, res.url)) canonical = normalizeUrl(abs);
      }
    } catch {
      canonical = null;
    }
    const externalId = canonical ?? normalizeUrl(res.url);

    await setItem(run.tenantId, item.id, {
      state: 'extracted',
      httpStatus: res.status,
      title: page.title,
      description: page.description,
      content: page.markdown,
      wordCount: page.wordCount,
      error: null,
      stats: { ...baseStats, externalId, canonical, publishedAt: page.publishedAt?.toISOString() ?? null },
    });
    log('extracted', { status: res.status, fetchMs, extractMs, bytes: res.body.length, words: page.wordCount, method: page.method },
      `crawl extracted: ${pathOf(item.url)} ${res.status} fetch ${fetchMs}ms, extract ${extractMs}ms, ${page.wordCount} words (${page.method})`);
  } catch (err) {
    logger.error({ err, runId: run.id, url: item.url }, 'crawl fetch step crashed');
    await retryLater(run, item, `Unexpected error: ${(err as Error).message}`.slice(0, 300), 60).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// EMBED
// ---------------------------------------------------------------------------

async function processEmbedBatch(run: CrawlRun, items: Claimed[]) {
  const tenantId = run.tenantId;
  const provider = getEmbeddingProvider();
  const batchStart = Date.now();

  type Ready = { item: Claimed; externalId: string; contentHash: string; chunks: ReturnType<typeof chunkMarkdown>; publishedAt: Date | null; canonical: string | null };
  const ready: Ready[] = [];

  for (const item of items) {
    const stats = (item.stats ?? {}) as { externalId?: string; canonical?: string | null; publishedAt?: string | null };
    const content = item.content ?? '';
    const externalId = stats.externalId ?? normalizeUrl(item.url);
    const contentHash = sha256(`${CHUNKER_VERSION}|${provider.model}|${sha256(content)}`);
    const publishedAt = stats.publishedAt ? new Date(stats.publishedAt) : null;

    const existing = await withTenant(tenantId, (tx) => tx.kbDocument.findUnique({ where: { sourceId_externalId: { sourceId: run.sourceId, externalId } } }));
    if (existing && existing.status === 'ready' && existing.contentHash === contentHash) {
      await withTenant(tenantId, (tx) => tx.kbDocument.update({ where: { id: existing.id }, data: { lastCrawledAt: new Date(), lastmod: item.lastmod, kind: item.kind, url: externalId } }));
      await setItem(tenantId, item.id, { state: 'unchanged', documentId: existing.id, error: null });
      logger.info({ event: 'crawl_item', tenantId, runId: run.id, url: item.url, outcome: 'unchanged' }, `crawl unchanged: ${pathOf(item.url)}`);
      continue;
    }

    const chunks = chunkMarkdown(content, item.title ?? externalId);
    if (chunks.length === 0 || chunks.length > MAX_CHUNKS_PER_DOCUMENT) {
      await setItem(tenantId, item.id, { state: 'failed', error: chunks.length === 0 ? 'No text to index' : `Page produces ${chunks.length} chunks (limit ${MAX_CHUNKS_PER_DOCUMENT})` });
      continue;
    }
    ready.push({ item, externalId, contentHash, chunks, publishedAt, canonical: stats.canonical ?? null });
  }
  if (!ready.length) return;

  // One call for the whole batch: the model server batches internally, and the network round trip is paid once.
  const texts = ready.flatMap((r) => r.chunks.map((c) => c.contextText));
  const tEmbed = Date.now();
  let vectors: number[][];
  try {
    vectors = await provider.embedDocuments(texts);
    await recordEmbeddingUsage(tenantId, { purpose: 'ingest', model: provider.model, texts });
    if (vectors.length !== texts.length || vectors.some((v) => v.length !== provider.dimensions)) throw new Error('The embedding model returned an unexpected number of vectors');
  } catch (err) {
    const msg = (err as Error).message.slice(0, 250);
    logger.warn({ err: msg, runId: run.id, items: ready.length }, 'embedding failed for a batch; will retry');
    for (const r of ready) {
      const tries = Number((r.item.stats as { embedAttempts?: number } | null)?.embedAttempts ?? 0) + 1;
      const stats = { ...(r.item.stats ?? {}), embedAttempts: tries } as Prisma.InputJsonValue;
      if (tries >= MAX_EMBED_ATTEMPTS) await setItem(tenantId, r.item.id, { state: 'failed', error: `Embedding failed: ${msg}`, stats });
      else await setItem(tenantId, r.item.id, { state: 'extracted', error: `Embedding failed, retrying: ${msg}`, notBefore: new Date(Date.now() + 30_000 * tries), stats });
    }
    return;
  }
  const embedMs = Date.now() - tEmbed;

  let offset = 0;
  let dbMs = 0;
  let chunkTotal = 0;
  for (const r of ready) {
    const vecs = vectors.slice(offset, offset + r.chunks.length);
    offset += r.chunks.length;
    const share = r.chunks.length / texts.length;
    try {
      const tDb = Date.now();
      const { documentId, replaced } = await storeWebDocument(tenantId, run.sourceId, {
        externalId: r.externalId,
        url: r.externalId,
        canonicalUrl: r.canonical,
        kind: r.item.kind,
        title: r.item.title ?? r.externalId,
        summary: r.item.description,
        lastmod: r.item.lastmod,
        publishedAt: r.publishedAt,
        contentHash: r.contentHash,
        chunks: r.chunks,
        vectors: vecs,
        model: provider.model,
      });
      const ms = Date.now() - tDb;
      dbMs += ms;
      chunkTotal += r.chunks.length;
      await setItem(tenantId, r.item.id, {
        state: 'done',
        documentId,
        chunks: r.chunks.length,
        error: null,
        stats: { ...(r.item.stats ?? {}), embedMs: Math.round(embedMs * share), dbMs: ms, replaced } as Prisma.InputJsonValue,
      });
    } catch (err) {
      logger.error({ err, runId: run.id, url: r.item.url }, 'could not store a crawled page');
      await setItem(tenantId, r.item.id, { state: 'failed', error: `Could not save the page: ${(err as Error).message.slice(0, 200)}` });
    }
  }

  logger.info(
    {
      event: 'crawl_embed_batch', tenantId, runId: run.id, embeddingModel: provider.model, items: ready.length, chunks: chunkTotal,
      embedMs, dbMs, totalMs: Date.now() - batchStart, chunksPerSec: Number((texts.length / Math.max(embedMs / 1000, 0.001)).toFixed(2)),
    },
    `crawl embedded ${ready.length} page(s), ${chunkTotal} chunk(s) in ${embedMs}ms (${(texts.length / Math.max(embedMs / 1000, 0.001)).toFixed(2)} chunks/s), db ${dbMs}ms`,
  );
}

// ---------------------------------------------------------------------------
// Finishing runs and recovering stuck work
// ---------------------------------------------------------------------------

async function finalizeIfDone(run: CrawlRun) {
  const open = await withTenant(run.tenantId, (tx) =>
    tx.crawlItem.count({ where: { runId: run.id, state: { in: ['pending', 'fetching', 'extracted', 'embedding'] } } }),
  );
  if (open > 0) return;

  const agg = await withTenant(run.tenantId, (tx) =>
    tx.$queryRaw<{ state: string; n: bigint; chunks: bigint | null; embed_ms: number | null }[]>`
      SELECT state, count(*) AS n, sum(chunks) AS chunks, sum((stats->>'embedMs')::float8) AS embed_ms
      FROM crawl_items WHERE run_id = ${run.id}::uuid GROUP BY state`,
  );
  const by = Object.fromEntries(agg.map((a) => [a.state, Number(a.n)]));
  const chunks = agg.reduce((n, a) => n + Number(a.chunks ?? 0), 0);
  const embedMs = agg.reduce((n, a) => n + (a.embed_ms ?? 0), 0);
  const failed = by.failed ?? 0;
  const durationMs = Date.now() - run.createdAt.getTime();
  const stats = {
    done: by.done ?? 0, unchanged: by.unchanged ?? 0, skipped: by.skipped ?? 0, failed, chunks,
    durationMs, embedMs: Math.round(embedMs), embedChunksPerSec: embedMs > 0 ? Number((chunks / (embedMs / 1000)).toFixed(2)) : null,
  };

  // Only close a run that is still running (a cancel may have won the race).
  const res = await prisma.crawlRun.updateMany({
    where: { id: run.id, status: 'running' },
    data: { status: failed > 0 ? 'completed_with_errors' : 'completed', finishedAt: new Date(), stats },
  });
  if (res.count === 0) return;
  await withTenant(run.tenantId, (tx) => tx.kbSource.update({ where: { id: run.sourceId }, data: { lastSyncAt: new Date() } })).catch(() => undefined);
  logger.info(
    { event: 'crawl_run_done', tenantId: run.tenantId, runId: run.id, pages: run.total, ...stats },
    `crawl finished: ${stats.done} indexed, ${stats.unchanged} unchanged, ${stats.skipped} skipped, ${failed} failed, ${chunks} chunks in ${Math.round(durationMs / 1000)}s`,
  );
}

async function recoverStale(runs: CrawlRun[]) {
  for (const run of runs) {
    await withTenant(run.tenantId, async (tx) => {
      const cutoff = new Date(Date.now() - STALE_LOCK_MS);
      await tx.crawlItem.updateMany({ where: { runId: run.id, state: 'fetching', lockedAt: { lt: cutoff } }, data: { state: 'pending', lockedAt: null } });
      await tx.crawlItem.updateMany({ where: { runId: run.id, state: 'embedding', lockedAt: { lt: cutoff } }, data: { state: 'extracted', lockedAt: null } });
    });
  }
}

// ---------------------------------------------------------------------------
// The loops
// ---------------------------------------------------------------------------

export interface CrawlWorker {
  stop(): Promise<void>;
}

export function startCrawlWorker(): CrawlWorker {
  let running = true;
  let inFlightFetches = 0;
  let embedBusy = false;
  let rotate = 0;
  let lastRecover = 0;

  const activeRuns = () => prisma.crawlRun.findMany({ where: { status: 'running' }, orderBy: { createdAt: 'asc' } });

  async function fetchLoop() {
    while (running) {
      let worked = false;
      try {
        const runs = await activeRuns();
        if (Date.now() - lastRecover > 60_000) {
          lastRecover = Date.now();
          await recoverStale(runs);
        }
        for (const run of runs) {
          const slots = env.CRAWL_FETCH_CONCURRENCY - inFlightFetches;
          if (slots > 0) {
            const backlog = await withTenant(run.tenantId, (tx) => tx.crawlItem.count({ where: { runId: run.id, state: { in: ['extracted', 'embedding'] } } }));
            if (backlog < EXTRACTED_BACKLOG) {
              const items = await claim(run.tenantId, run.id, 'pending', 'fetching', slots);
              for (const item of items) {
                worked = true;
                inFlightFetches++;
                void processFetch(run, item).finally(() => {
                  inFlightFetches--;
                });
              }
            }
          }
          if (inFlightFetches === 0 && !embedBusy) await finalizeIfDone(run);
        }
      } catch (err) {
        logger.error({ err }, 'crawl fetch loop error');
      }
      await sleep(worked ? BUSY_POLL_MS : POLL_MS);
    }
  }

  async function embedLoop() {
    while (running) {
      let worked = false;
      try {
        const runs = await activeRuns();
        for (let i = 0; i < runs.length && running; i++) {
          const run = runs[(i + rotate) % runs.length] as CrawlRun;
          const items = await claim(run.tenantId, run.id, 'extracted', 'embedding', EMBED_ITEMS_PER_BATCH);
          if (!items.length) continue;
          worked = true;
          embedBusy = true;
          try {
            await processEmbedBatch(run, items);
          } finally {
            embedBusy = false;
          }
          rotate++;
          break; // one batch per pass, so several runs take turns
        }
      } catch (err) {
        embedBusy = false;
        logger.error({ err }, 'crawl embed loop error');
        await sleep(5000);
      }
      await sleep(worked ? 50 : POLL_MS);
    }
  }

  const loops = [fetchLoop(), embedLoop()];
  logger.info(
    { fetchConcurrency: env.CRAWL_FETCH_CONCURRENCY, requestsPerSecond: env.CRAWL_REQUESTS_PER_SECOND, embeddingProvider: env.EMBEDDING_PROVIDER },
    'crawl worker started',
  );

  return {
    async stop() {
      running = false;
      const deadline = Date.now() + 10_000;
      while ((inFlightFetches > 0 || embedBusy) && Date.now() < deadline) await sleep(100);
      await Promise.race([Promise.allSettled(loops), sleep(2000)]);
    },
  };
}
