import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma';
import { withTenant } from '../src/db/tenantContext';
import { createTenant } from '../src/tenants/tenant.service';

const cfg = { tone: 'friendly', instructions: '', language: 'en', alwaysEscalate: [], coverageThreshold: 0.35, confidenceThreshold: 0.7, fallbackMessage: 'fallback' };
const suffix = Date.now().toString(36);
let a: string;
let b: string;

beforeAll(async () => {
  a = (await createTenant({ name: 'A', slug: `iso-a-${suffix}`, config: cfg })).tenant.id;
  b = (await createTenant({ name: 'B', slug: `iso-b-${suffix}`, config: cfg })).tenant.id;
  for (const id of [a, b]) {
    await withTenant(id, async (tx) => {
      const source = await tx.kbSource.create({ data: { tenantId: id, type: 'upload', name: 'src' } });
      const doc = await tx.kbDocument.create({
        data: { tenantId: id, sourceId: source.id, externalId: 'd1', title: 'Doc', contentHash: 'h' },
      });
      await tx.kbChunk.create({
        data: { tenantId: id, documentId: doc.id, ordinal: 0, headingPath: 'H', text: 't', contextText: 'Doc > H t', tokenCount: 1 },
      });
    });
  }
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [a, b] } } });
  await prisma.$disconnect();
});

describe('tenant isolation (Row-Level Security)', () => {
  it("a tenant only sees its own chunks", async () => {
    const rows = await withTenant(a, (tx) => tx.kbChunk.findMany());
    expect(rows).toHaveLength(1);
    expect(rows.every((r) => r.tenantId === a)).toBe(true);
  });

  it('cannot read another tenant even when asking for its id explicitly', async () => {
    const rows = await withTenant(a, (tx) => tx.kbChunk.findMany({ where: { tenantId: b } }));
    expect(rows).toHaveLength(0);
  });

  it('cannot write rows for another tenant', async () => {
    await expect(
      withTenant(a, (tx) => tx.kbSource.create({ data: { tenantId: b, type: 'upload', name: 'evil' } })),
    ).rejects.toThrow();
  });

  it('sees nothing when no tenant context is set', async () => {
    expect(await prisma.kbChunk.count()).toBe(0);
  });

  it('hybrid-search primitives work: generated tsv column is populated', async () => {
    const rows = await withTenant(a, (tx) =>
      tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM kb_chunks WHERE tsv @@ websearch_to_tsquery('english', 'doc')`,
    );
    expect(rows[0]?.n).toBe(1);
  });
});
