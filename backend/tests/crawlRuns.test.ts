import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cancelRun, getRun, getSavedSource, listItems, listRuns, retryFailed } from '../src/crawl/service';
import { prisma } from '../src/db/prisma';
import { withTenant } from '../src/db/tenantContext';
import { createTenant } from '../src/tenants/tenant.service';

const cfg = { tone: 't', instructions: '', language: 'en', alwaysEscalate: [], coverageThreshold: 0.2, confidenceThreshold: 0.7, fallbackMessage: 'f' };
const suffix = Date.now().toString(36);
let a: string;
let b: string;
let runId: string;

beforeAll(async () => {
  a = (await createTenant({ name: 'A', slug: `crun-a-${suffix}`, config: cfg })).tenant.id;
  b = (await createTenant({ name: 'B', slug: `crun-b-${suffix}`, config: cfg })).tenant.id;
  const source = await withTenant(a, (tx) => tx.kbSource.create({ data: { tenantId: a, type: 'sitemap', name: 'acme.com', config: { rootUrl: 'https://acme.com/sitemap.xml' } } }));
  const run = await prisma.crawlRun.create({ data: { tenantId: a, sourceId: source.id, status: 'running', selection: [], total: 6, estimate: { estMinutes: 3 } } });
  runId = run.id;
  const states = ['done', 'done', 'unchanged', 'skipped', 'failed', 'pending'] as const;
  await withTenant(a, (tx) =>
    tx.crawlItem.createMany({
      data: states.map((state, i) => ({ tenantId: a, runId, seq: i, url: `https://acme.com/p${i}`, sitemapUrl: 'https://acme.com/post-sitemap.xml', kind: 'post', state, error: state === 'failed' ? 'Page not found (404)' : null })),
    }),
  );
});
afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [a, b] } } });
  await prisma.$disconnect();
});

describe('crawl progress (what the panel reads)', () => {
  it('lists runs with the site name and per-state counts', async () => {
    const runs = await listRuns(a);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ id: runId, site: 'acme.com', status: 'running', total: 6, finished: 5, percent: 83 });
    expect(runs[0]!.counts).toMatchObject({ done: 2, unchanged: 1, skipped: 1, failed: 1, pending: 1 });
  });

  it('shows one run, and its pages filtered by result', async () => {
    expect((await getRun(a, runId)).etaMinutes).toBe(3); // too early to measure: falls back to the estimate made at the start
    const failed = await listItems(a, runId, { state: 'failed', offset: 0, limit: 50 });
    expect(failed.total).toBe(1);
    expect(failed.items[0]).toMatchObject({ url: 'https://acme.com/p4', error: 'Page not found (404)' });
    expect((await listItems(a, runId, { offset: 0, limit: 2 })).items).toHaveLength(2);
  });

  it("remembers what the tenant chose, per site", async () => {
    const saved = await getSavedSource(a);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: 'acme.com', config: { rootUrl: 'https://acme.com/sitemap.xml' } });
  });

  it("never shows one tenant another tenant's crawl", async () => {
    expect(await listRuns(b)).toEqual([]);
    await expect(getRun(b, runId)).rejects.toThrow(/not found/i);
    await expect(listItems(b, runId, { offset: 0, limit: 10 })).rejects.toThrow(/not found/i);
    await expect(retryFailed(b, runId)).rejects.toThrow(/not found/i);
    await expect(cancelRun(b, runId)).rejects.toThrow(/not found/i);
    expect(await getSavedSource(b)).toEqual([]);
  });

  it('retries only the failed pages, and cancelling stops what is left', async () => {
    expect(await retryFailed(a, runId)).toEqual({ retried: 1 });
    expect((await getRun(a, runId)).counts).toMatchObject({ failed: 0, pending: 2 });

    expect(await cancelRun(a, runId)).toEqual({ cancelled: true });
    const after = await getRun(a, runId);
    expect(after.status).toBe('cancelled');
    expect(after.counts.pending).toBe(0);
    expect(after.counts.skipped).toBe(3); // the one skipped earlier plus the two that were waiting
    expect(await cancelRun(a, runId)).toEqual({ cancelled: false }); // already over
    await expect(retryFailed(a, runId)).rejects.toThrow(/cancelled/i);
  });
});
