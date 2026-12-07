import { withTenant } from '../db/tenantContext';
import { insertChunks } from '../ingest/ingest.service';
import type { Chunk } from '../ingest/types';

export interface WebDocumentInput {
  externalId: string; // the normalised canonical URL: the page's identity inside its source
  url: string;
  canonicalUrl: string | null;
  kind: string | null;
  title: string;
  summary: string | null;
  lastmod: Date | null;
  publishedAt: Date | null;
  contentHash: string;
  chunks: Chunk[];
  vectors: number[][];
  model: string;
}

/**
 * Writes one page as a document with its chunks, atomically: readers see the old chunks or the new ones, never a
 * half-written page. Network calls (fetching, embedding) happen BEFORE this, never inside the transaction.
 */
export async function storeWebDocument(tenantId: string, sourceId: string, d: WebDocumentInput): Promise<{ documentId: string; replaced: boolean }> {
  return withTenant(
    tenantId,
    async (tx) => {
      const existing = await tx.kbDocument.findUnique({ where: { sourceId_externalId: { sourceId, externalId: d.externalId } } });
      const fields = {
        title: d.title,
        contentHash: d.contentHash,
        status: 'ready',
        url: d.url,
        canonicalUrl: d.canonicalUrl,
        kind: d.kind,
        summary: d.summary,
        lastmod: d.lastmod,
        publishedAt: d.publishedAt,
        lastCrawledAt: new Date(),
      };
      const doc = existing
        ? await tx.kbDocument.update({ where: { id: existing.id }, data: { ...fields, version: { increment: 1 } } })
        : await tx.kbDocument.create({ data: { tenantId, sourceId, externalId: d.externalId, ...fields } });
      await tx.kbChunk.deleteMany({ where: { documentId: doc.id } });
      await insertChunks(tx, tenantId, doc.id, d.chunks, d.vectors, d.model);
      return { documentId: doc.id, replaced: Boolean(existing) };
    },
    { timeoutMs: 60_000 },
  );
}
