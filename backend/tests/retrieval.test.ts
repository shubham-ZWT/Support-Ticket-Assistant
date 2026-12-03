import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma';
import { withTenant } from '../src/db/tenantContext';
import * as ingest from '../src/ingest/ingest.service';
import { getEmbeddingProvider } from '../src/llm/embeddings';
import { retrieve } from '../src/retrieval/retrieve';
import { keywordSearch } from '../src/retrieval/search';
import { createTenant } from '../src/tenants/tenant.service';

const cfg = { tone: 't', instructions: '', language: 'en', alwaysEscalate: [], coverageThreshold: 0.2, confidenceThreshold: 0.7, fallbackMessage: 'f' };
const suffix = Date.now().toString(36);
let a: string;
let b: string;

const KB = `# Support Handbook

## Password reset

If the reset email never arrives, check your spam folder first. Reset links expire after sixty minutes, so request a new link if it no longer works. Make sure the address matches the one registered on your account.

## Rate limits

The API allows one hundred requests per minute per key. When you exceed the limit the API answers with HTTP 429. Use exponential backoff and retry after the delay given in the Retry-After header.

## Error codes

Error ERR_AUTH_17 means the signing secret is wrong or expired. Rotate the secret in the dashboard and redeploy the integration to clear it.

## Refunds

Customers may request a refund within thirty days of purchase. Refunds are returned to the original payment method within five business days after approval.

## Single sign-on

To configure Okta single sign-on, create a SAML application in the Okta admin console and paste the metadata URL into the SSO settings page.
`;

async function waitForJob(tenantId: string, jobId: string) {
  for (let i = 0; i < 100; i++) {
    const job = await ingest.getJob(tenantId, jobId);
    if (!['queued', 'processing'].includes(job.status)) return job;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('job timed out');
}

beforeAll(async () => {
  a = (await createTenant({ name: 'A', slug: `ret-a-${suffix}`, config: cfg })).tenant.id;
  b = (await createTenant({ name: 'B', slug: `ret-b-${suffix}`, config: cfg })).tenant.id;
  const [job] = await ingest.enqueueIngestion(a, [{ filename: 'handbook.md', buffer: Buffer.from(KB) }]);
  expect((await waitForJob(a, job!.id)).status).toBe('ready');
  // Tenant B gets a different KB so cross-tenant leakage would be visible.
  const [jobB] = await ingest.enqueueIngestion(b, [{ filename: 'other.md', buffer: Buffer.from('# Secrets\n\n## Roadmap\n\nProject Falcon launches in March and the secret code word is pineapple, shipped to nobody else at all.') }]);
  expect((await waitForJob(b, jobB!.id)).status).toBe('ready');
});
afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [a, b] } } });
  await prisma.$disconnect();
});

describe('hybrid retrieval', () => {
  it('returns the relevant section first for a natural-language question', async () => {
    const r = await retrieve(a, 'my requests keep getting HTTP 429, how should I retry with backoff?');
    expect(r.chunks[0]!.headingPath).toContain('Rate limits');
    expect(r.coverage.covered).toBe(true);
    expect(r.chunks[0]!.documentTitle).toBe('Support Handbook');
  });

  it('keyword search rescues exact tokens (error codes)', async () => {
    const r = await retrieve(a, 'ERR_AUTH_17', { mode: 'keyword' });
    expect(r.chunks[0]!.headingPath).toContain('Error codes');
    expect(r.chunks[0]!.keywordRank).toBe(1);
    expect(r.chunks[0]!.vectorRank).toBeNull();
    expect(r.chunks[0]!.similarity).toBeNull(); // pure keyword mode does not embed the query
  });

  it('keyword hits carry a cosine similarity when the query vector is supplied (hybrid mode)', async () => {
    const provider = getEmbeddingProvider();
    const hits = await keywordSearch(a, 'ERR_AUTH_17', 5, { queryVec: await provider.embedQuery('ERR_AUTH_17'), model: provider.model });
    expect(hits[0]!.headingPath).toContain('Error codes');
    expect(hits[0]!.similarity).not.toBeNull();
  });

  it('hybrid reports both ranks for chunks found by both searches', async () => {
    const r = await retrieve(a, 'how do I get a refund within thirty days');
    const top = r.chunks[0]!;
    expect(top.headingPath).toContain('Refunds');
    expect(top.vectorRank).not.toBeNull();
    expect(top.keywordRank).not.toBeNull();
    expect(top.fusedScore).toBeGreaterThan(1 / 61);
  });

  it('coverage gate refuses an off-topic question using raw similarity', async () => {
    const q = 'do you sell dedicated hosting plans on Mars';
    const off = await retrieve(a, q, { coverageThreshold: 0.2 });
    expect(off.coverage.covered).toBe(false);
    expect(off.coverage.topSimilarity!).toBeLessThan(0.2);
    // the fused score alone would have looked fine, which is why it is not used for gating
    expect(off.chunks[0]!.fusedScore).toBeGreaterThan(0);

    const on = await retrieve(a, 'Okta single sign-on SAML setup', { coverageThreshold: 0.2 });
    expect(on.coverage.covered).toBe(true);
  });

  it('respects topK and the token budget', async () => {
    const r = await retrieve(a, 'api refund okta password', { topK: 2 });
    expect(r.chunks.length).toBeLessThanOrEqual(2);
    const tiny = await retrieve(a, 'api refund okta password', { topK: 5, maxContextTokens: 1 });
    expect(tiny.chunks).toHaveLength(1); // always keeps the best chunk
  });

  it("never returns another tenant's chunks, in any mode", async () => {
    for (const mode of ['hybrid', 'vector', 'keyword'] as const) {
      const r = await retrieve(a, 'Project Falcon secret code word pineapple', { mode, coverageThreshold: 0 });
      expect(r.chunks.every((c) => !c.text.includes('pineapple'))).toBe(true);
    }
    const mine = await retrieve(b, 'Project Falcon secret code word pineapple', { coverageThreshold: 0 });
    expect(mine.chunks[0]!.text).toContain('pineapple');
  });

  it('ignores vectors embedded with a different model', async () => {
    await withTenant(b, (tx) => tx.$executeRaw`UPDATE kb_chunks SET embedding_model = 'some-other-model'`);
    const v = await retrieve(b, 'Project Falcon', { mode: 'vector', coverageThreshold: 0 });
    expect(v.chunks).toHaveLength(0);
    const k = await retrieve(b, 'Project Falcon', { mode: 'keyword', coverageThreshold: 0 });
    expect(k.chunks.length).toBeGreaterThan(0); // keyword search is model-independent
    expect(k.chunks[0]!.similarity).toBeNull(); // but similarity is withheld across models
  });

  it('returns an empty, uncovered result for an empty KB', async () => {
    const c = (await createTenant({ name: 'C', slug: `ret-c-${suffix}`, config: cfg })).tenant.id;
    try {
      const r = await retrieve(c, 'anything at all');
      expect(r.chunks).toEqual([]);
      expect(r.coverage.covered).toBe(false);
    } finally {
      await prisma.tenant.delete({ where: { id: c } });
    }
  });
});
