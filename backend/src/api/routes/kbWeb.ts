import { Router } from 'express';
import { z } from 'zod';
import * as crawl from '../../crawl/service';
import { FetchBlockedError } from '../../crawl/safeFetch';
import { badRequest } from '../../lib/errors';
import { getTenant } from '../../tenants/tenant.service';
import { heavyLimit } from '../middleware/rateLimit';

/** Mounted under /admin/tenants/:id/kb/web (tenant managers only, like the rest of the knowledge base). */
export const kbWebRouter = Router({ mergeParams: true });

const tenantParam = z.object({ id: z.string().uuid() });
const runParams = z.object({ id: z.string().uuid(), runId: z.string().uuid() });
const urlField = z.string().trim().min(8).max(2000).url();

/** The crawler refuses to touch internal addresses; show that as a plain 400, not a 500. */
const guard = <T>(fn: () => Promise<T>): Promise<T> =>
  fn().catch((e) => {
    throw e instanceof FetchBlockedError ? badRequest(e.message) : e;
  });

// Step 1: what is on the site? One row per sub-sitemap, with its page count.
kbWebRouter.post('/discover', heavyLimit, async (req, res) => {
  const { id } = tenantParam.parse(req.params);
  await getTenant(id);
  const { url } = z.object({ url: urlField }).parse(req.body);
  res.json(await guard(() => crawl.discover(id, url)));
});

// Step 2: the pages inside one sub-sitemap (paged, searchable).
kbWebRouter.get('/sitemaps/urls', heavyLimit, async (req, res) => {
  const { id } = tenantParam.parse(req.params);
  await getTenant(id);
  const q = z
    .object({
      sitemap: urlField,
      root: urlField,
      offset: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(500).default(100),
      q: z.string().trim().max(200).optional(),
    })
    .parse(req.query);
  res.json(await guard(() => crawl.listSitemapUrls(q.sitemap, q.root, { offset: q.offset, limit: q.limit, q: q.q })));
});

// See exactly what would be indexed for one page, without storing anything.
kbWebRouter.post('/preview', heavyLimit, async (req, res) => {
  const { id } = tenantParam.parse(req.params);
  await getTenant(id);
  const { url, root } = z.object({ url: urlField, root: urlField.optional() }).parse(req.body);
  res.json(await guard(() => crawl.previewPage(url, root)));
});

const selectionSchema = z.object({
  sitemap: urlField,
  mode: z.enum(['all', 'only', 'except']),
  urls: z.array(z.string().max(2000)).max(50_000).optional(),
});

const createRunBody = z.object({
  rootUrl: urlField,
  selection: z.array(selectionSchema).min(1).max(200),
  exclude: z.array(z.string().trim().min(1).max(300)).max(50).default([]),
  /** Only work out how many pages, chunks and minutes this would take. Nothing is created. */
  dryRun: z.boolean().default(false),
});

// Step 3: estimate (dryRun) or start the crawl.
kbWebRouter.post('/runs', heavyLimit, async (req, res) => {
  const { id } = tenantParam.parse(req.params);
  await getTenant(id);
  const body = createRunBody.parse(req.body);
  const result = await guard(() => crawl.createRun(id, body));
  res.status(result.dryRun ? 200 : 202).json(result);
});

kbWebRouter.get('/runs', async (req, res) => {
  const { id } = tenantParam.parse(req.params);
  res.json(await crawl.listRuns(id));
});

kbWebRouter.get('/runs/:runId', async (req, res) => {
  const { id, runId } = runParams.parse(req.params);
  res.json(await crawl.getRun(id, runId));
});

kbWebRouter.get('/runs/:runId/items', async (req, res) => {
  const { id, runId } = runParams.parse(req.params);
  const q = z
    .object({
      state: z.enum(['pending', 'fetching', 'extracted', 'embedding', 'done', 'unchanged', 'skipped', 'failed']).optional(),
      offset: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(200).default(50),
    })
    .parse(req.query);
  res.json(await crawl.listItems(id, runId, q));
});

kbWebRouter.post('/runs/:runId/retry', async (req, res) => {
  const { id, runId } = runParams.parse(req.params);
  res.json(await crawl.retryFailed(id, runId));
});

kbWebRouter.post('/runs/:runId/cancel', async (req, res) => {
  const { id, runId } = runParams.parse(req.params);
  res.json(await crawl.cancelRun(id, runId));
});

// What the tenant ticked last time.
kbWebRouter.get('/source', async (req, res) => {
  const { id } = tenantParam.parse(req.params);
  res.json(await crawl.getSavedSource(id));
});
