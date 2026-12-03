import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma';
import { withTenant } from '../src/db/tenantContext';
import * as ingest from '../src/ingest/ingest.service';
import { getEmbeddingProvider } from '../src/llm/embeddings';
import { createTenant } from '../src/tenants/tenant.service';

const cfg = { tone: 't', instructions: '', language: 'en', alwaysEscalate: [], coverageThreshold: 0.35, confidenceThreshold: 0.7, fallbackMessage: 'f' };
const suffix = Date.now().toString(36);
let a: string;
let b: string;

const md = (extra = '') => Buffer.from(`# Help Center

## Password reset

If the reset email never arrives, check your spam folder first. Reset links expire after 60 minutes, so request a new one if the link no longer works. Make sure the address matches the one on your account.

## Rate limits

The API allows 100 requests per minute per key. When you exceed the limit the API returns HTTP 429. Use exponential backoff and retry after the delay in the Retry-After header.
${extra}`);

async function waitForJob(tenantId: string, jobId: string) {
  for (let i = 0; i < 100; i++) {
    const job = await ingest.getJob(tenantId, jobId);
    if (!['queued', 'processing'].includes(job.status)) return job;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('job timed out');
}

beforeAll(async () => {
  a = (await createTenant({ name: 'A', slug: `ing-a-${suffix}`, config: cfg })).tenant.id;
  b = (await createTenant({ name: 'B', slug: `ing-b-${suffix}`, config: cfg })).tenant.id;
});
afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [a, b] } } });
  await prisma.$disconnect();
});

describe('ingestion pipeline (end to end, local embedder)', () => {
  it('ingests a file: chunks, embeddings and keyword index are all stored', async () => {
    const [job] = await ingest.enqueueIngestion(a, [{ filename: 'help.md', buffer: md() }]);
    const done = await waitForJob(a, job!.id);
    expect(done.status).toBe('ready');
    expect((done.stats as { chunks: number }).chunks).toBeGreaterThanOrEqual(2);

    const [row] = await withTenant(a, (tx) =>
      tx.$queryRaw<{ total: number; embedded: number; indexed: number; dims: number }[]>`
        SELECT count(*)::int AS total,
               count(embedding)::int AS embedded,
               count(*) FILTER (WHERE tsv IS NOT NULL AND tsv <> ''::tsvector)::int AS indexed,
               max(vector_dims(embedding))::int AS dims
        FROM kb_chunks`,
    );
    expect(row!.embedded).toBe(row!.total);
    expect(row!.indexed).toBe(row!.total);
    expect(row!.dims).toBe(1024);
  });

  it('vector search returns the relevant chunk first (pipeline is retrievable)', async () => {
    const q = await getEmbeddingProvider().embedQuery('API returns 429 too many requests, how do I backoff');
    const rows = await withTenant(a, (tx) =>
      tx.$queryRaw<{ heading_path: string }[]>`
        SELECT heading_path FROM kb_chunks ORDER BY embedding <=> ${`[${q.join(',')}]`}::vector LIMIT 1`,
    );
    expect(rows[0]!.heading_path).toContain('Rate limits');
  });

  it('skips unchanged content, and atomically replaces changed content', async () => {
    const [same] = await ingest.enqueueIngestion(a, [{ filename: 'help.md', buffer: md() }]);
    expect((await waitForJob(a, same!.id)).status).toBe('unchanged');

    const before = await ingest.listDocuments(a);
    const [changed] = await ingest.enqueueIngestion(a, [{ filename: 'help.md', buffer: md('\n## Shipping\n\nOrders ship within two business days of payment confirmation, and tracking is emailed once the parcel leaves the warehouse.') }]);
    const done = await waitForJob(a, changed!.id);
    expect(done.status).toBe('ready');

    const after = await ingest.listDocuments(a);
    expect(after).toHaveLength(1); // same document, not a duplicate
    expect(after[0]!.version).toBe(before[0]!.version + 1);
    expect(after[0]!.chunks).toBeGreaterThan(before[0]!.chunks);
    const paths = (await ingest.listChunks(a, after[0]!.id)).map((c) => c.headingPath).join('|');
    expect(paths).toContain('Shipping');
  });

  it('reports failures on the job instead of throwing', async () => {
    const [job] = await ingest.enqueueIngestion(a, [{ filename: 'empty.md', buffer: Buffer.from('# Only a title') }]);
    const done = await waitForJob(a, job!.id);
    expect(done.status).toBe('failed');
    expect(done.error).toMatch(/No extractable text/);
  });

  it('keeps tenants separate and deletes cascade to chunks', async () => {
    expect(await ingest.listDocuments(b)).toHaveLength(0);
    expect(await withTenant(b, (tx) => tx.kbChunk.count())).toBe(0);

    const [doc] = await ingest.listDocuments(a);
    await expect(ingest.deleteDocument(b, doc!.id)).rejects.toThrow(/not found/i); // other tenant cannot delete it
    await ingest.deleteDocument(a, doc!.id);
    expect(await withTenant(a, (tx) => tx.kbChunk.count())).toBe(0);
  });
});
