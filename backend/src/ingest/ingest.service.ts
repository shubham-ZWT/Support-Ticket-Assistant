import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { withTenant, type Tx } from '../db/tenantContext';
import { sha256 } from '../lib/crypto';
import { notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { getEmbeddingProvider } from '../llm/embeddings';
import { recordEmbeddingUsage } from '../usage/collector';
import { chunkMarkdown } from './chunker';
import { parseDocument } from './parsers';
import { CHUNKER_VERSION, type Chunk } from './types';

const MAX_CHUNKS_PER_DOCUMENT = 2000;
const INSERT_BATCH = 50;
const STALE_JOB_MS = 15 * 60_000;
const UPLOAD_SOURCE_NAME = 'Uploads';

// --------------------------------------------------------------------------
// Pure pipeline step (no DB): used by ingestion and by the preview endpoint
// --------------------------------------------------------------------------

export async function parseAndChunk(filename: string, buffer: Buffer) {
  const parsed = await parseDocument(filename, buffer);
  const chunks = chunkMarkdown(parsed.markdown, parsed.title);
  return { parsed, chunks };
}

// --------------------------------------------------------------------------
// Job queue (in-process). Buffers live in memory, so a restart loses queued work;
// stale jobs are failed lazily on read. Swap for a durable queue + object storage in production.
// --------------------------------------------------------------------------

interface QueuedWork { tenantId: string; jobId: string; filename: string; buffer: Buffer }
const queue: QueuedWork[] = [];
let active = 0;
const CONCURRENCY = 2;

function pump() {
  while (active < CONCURRENCY && queue.length) {
    const work = queue.shift() as QueuedWork;
    active++;
    runJob(work)
      .catch((err) => logger.error({ err, jobId: work.jobId }, 'ingestion runner crashed'))
      .finally(() => { active--; pump(); });
  }
}

export async function enqueueIngestion(tenantId: string, files: { filename: string; buffer: Buffer }[]) {
  const jobs = await withTenant(tenantId, async (tx) => {
    const source = await getOrCreateUploadSource(tx, tenantId);
    return Promise.all(
      files.map((f) => tx.ingestionJob.create({ data: { tenantId, sourceId: source.id, filename: f.filename } })),
    );
  });
  jobs.forEach((job, i) => queue.push({ tenantId, jobId: job.id, filename: (files[i] as { filename: string }).filename, buffer: (files[i] as { buffer: Buffer }).buffer }));
  pump();
  return jobs;
}

async function getOrCreateUploadSource(tx: Tx, tenantId: string) {
  const existing = await tx.kbSource.findFirst({ where: { tenantId, type: 'upload', name: UPLOAD_SOURCE_NAME } });
  return existing ?? tx.kbSource.create({ data: { tenantId, type: 'upload', name: UPLOAD_SOURCE_NAME } });
}

// --------------------------------------------------------------------------
// Job execution
// --------------------------------------------------------------------------

const vectorLiteral = (v: number[]) => `[${v.join(',')}]`;

async function runJob({ tenantId, jobId, filename, buffer }: QueuedWork) {
  const started = Date.now();
  const setJob = (data: Prisma.IngestionJobUpdateInput) =>
    withTenant(tenantId, (tx) => tx.ingestionJob.update({ where: { id: jobId }, data }));

  try {
    await setJob({ status: 'processing', startedAt: new Date() });
    const provider = getEmbeddingProvider();
    logger.info({ event: 'ingest_start', tenantId, jobId, filename, bytes: buffer.length, embeddingModel: provider.model }, `ingestion started: ${filename}`);

    // Hash covers file bytes AND the things that change the output, so tuning the chunker or
    // switching embedding model re-ingests automatically instead of leaving stale vectors.
    const contentHash = sha256(`${CHUNKER_VERSION}|${provider.model}|${sha256(buffer.toString('latin1'))}`);
    const externalId = filename.toLowerCase();

    const job = await withTenant(tenantId, (tx) => tx.ingestionJob.findUniqueOrThrow({ where: { id: jobId } }));
    const sourceId = job.sourceId as string;

    const existing = await withTenant(tenantId, (tx) =>
      tx.kbDocument.findUnique({ where: { sourceId_externalId: { sourceId, externalId } } }),
    );
    if (existing && existing.status === 'ready' && existing.contentHash === contentHash) {
      logger.info({ event: 'ingest_unchanged', tenantId, jobId, filename, ms: Date.now() - started }, `ingestion skipped, content unchanged: ${filename}`);
      await setJob({ status: 'unchanged', documentId: existing.id, finishedAt: new Date(), stats: { reason: 'identical content already ingested' } });
      return;
    }

    const tParse = Date.now();
    const { parsed, chunks } = await parseAndChunk(filename, buffer);
    const parseMs = Date.now() - tParse;
    if (chunks.length === 0) throw new Error('No extractable text content found in this file');
    if (chunks.length > MAX_CHUNKS_PER_DOCUMENT) throw new Error(`Document produces ${chunks.length} chunks (limit ${MAX_CHUNKS_PER_DOCUMENT})`);

    // Network call happens OUTSIDE the DB transaction so we never hold a transaction open on a slow API.
    const tEmbed = Date.now();
    const vectors = await provider.embedDocuments(chunks.map((c) => c.contextText));
    const embedMs = Date.now() - tEmbed;
    await recordEmbeddingUsage(tenantId, { purpose: 'ingest', model: provider.model, texts: chunks.map((c) => c.contextText) });
    if (vectors.length !== chunks.length || vectors.some((v) => v.length !== provider.dimensions)) {
      throw new Error('Embedding provider returned unexpected vector count or dimensions');
    }

    // Atomic swap: readers see the old chunks or the new chunks, never a half-ingested document.
    const tDb = Date.now();
    const documentId = await withTenant(
      tenantId,
      async (tx) => {
        const doc = existing
          ? await tx.kbDocument.update({
              where: { id: existing.id },
              data: { title: parsed.title, contentHash, version: { increment: 1 }, status: 'ready' },
            })
          : await tx.kbDocument.create({
              data: { tenantId, sourceId, externalId, title: parsed.title, contentHash, status: 'ready' },
            });
        await tx.kbChunk.deleteMany({ where: { documentId: doc.id } });
        await insertChunks(tx, tenantId, doc.id, chunks, vectors, provider.model);
        return doc.id;
      },
      { timeoutMs: 60_000 },
    );

    const dbMs = Date.now() - tDb;
    const totalMs = Date.now() - started;
    const tokens = chunks.reduce((n, c) => n + c.tokenCount, 0);
    logger.info(
      {
        event: 'ingest_done', tenantId, jobId, filename, chunks: chunks.length, tokens, embeddingModel: provider.model,
        parseMs, embedMs, dbMs, totalMs, chunksPerSec: Number((chunks.length / Math.max(embedMs / 1000, 0.001)).toFixed(2)),
        replacedExisting: Boolean(existing), warnings: parsed.warnings.length,
      },
      `ingestion done: ${filename} -> ${chunks.length} chunks in ${totalMs}ms (parse ${parseMs}, embed ${embedMs}, db ${dbMs})`,
    );
    await setJob({
      status: 'ready',
      documentId,
      finishedAt: new Date(),
      stats: {
        title: parsed.title,
        chunks: chunks.length,
        tokens: chunks.reduce((n, c) => n + c.tokenCount, 0),
        tableChunks: chunks.filter((c) => c.metadata.hasTable).length,
        embeddingModel: provider.model,
        warnings: parsed.warnings,
        ms: Date.now() - started,
        parseMs,
        embedMs,
        dbMs,
        chunksPerSec: Number((chunks.length / Math.max(embedMs / 1000, 0.001)).toFixed(2)),
        replacedExisting: Boolean(existing),
      },
    });
  } catch (err) {
    logger.warn({ err, jobId, filename }, 'ingestion failed');
    await setJob({ status: 'failed', error: (err as Error).message.slice(0, 500), finishedAt: new Date() }).catch(() => undefined);
  }
}

export async function insertChunks(tx: Tx, tenantId: string, documentId: string, chunks: Chunk[], vectors: number[][], model: string) {
  for (let i = 0; i < chunks.length; i += INSERT_BATCH) {
    const rows = chunks.slice(i, i + INSERT_BATCH).map((c, k) =>
      Prisma.sql`(${randomUUID()}::uuid, ${tenantId}::uuid, ${documentId}::uuid, ${c.ordinal}, ${c.headingPath}, ${c.text}, ${c.contextText}, ${c.tokenCount}, ${JSON.stringify(c.metadata)}::jsonb, ${vectorLiteral(vectors[i + k] as number[])}::vector, ${model})`,
    );
    await tx.$executeRaw`INSERT INTO kb_chunks (id, tenant_id, document_id, ordinal, heading_path, text, context_text, token_count, metadata, embedding, embedding_model) VALUES ${Prisma.join(rows)}`;
  }
}

// --------------------------------------------------------------------------
// Reads / deletes
// --------------------------------------------------------------------------

async function failStaleJobs(tenantId: string) {
  await withTenant(tenantId, (tx) =>
    tx.ingestionJob.updateMany({
      where: { status: { in: ['queued', 'processing'] }, createdAt: { lt: new Date(Date.now() - STALE_JOB_MS) } },
      data: { status: 'failed', error: 'Interrupted (server restarted or job timed out)', finishedAt: new Date() },
    }),
  );
}

export async function listJobs(tenantId: string, limit = 50) {
  await failStaleJobs(tenantId);
  return withTenant(tenantId, (tx) => tx.ingestionJob.findMany({ orderBy: { createdAt: 'desc' }, take: limit }));
}

export async function getJob(tenantId: string, jobId: string) {
  await failStaleJobs(tenantId);
  const job = await withTenant(tenantId, (tx) => tx.ingestionJob.findUnique({ where: { id: jobId } }));
  if (!job) throw notFound('Job not found');
  return job;
}

export async function listDocuments(tenantId: string) {
  return withTenant(tenantId, async (tx) => {
    const docs = await tx.kbDocument.findMany({ orderBy: { updatedAt: 'desc' } });
    const counts = await tx.kbChunk.groupBy({ by: ['documentId'], _count: { _all: true }, _sum: { tokenCount: true } });
    const byDoc = new Map(counts.map((c) => [c.documentId, c]));
    return docs.map((d) => ({
      id: d.id,
      title: d.title,
      filename: d.externalId,
      url: d.url,
      kind: d.kind,
      lastCrawledAt: d.lastCrawledAt,
      version: d.version,
      status: d.status,
      chunks: byDoc.get(d.id)?._count._all ?? 0,
      tokens: byDoc.get(d.id)?._sum.tokenCount ?? 0,
      updatedAt: d.updatedAt,
    }));
  });
}

export async function listChunks(tenantId: string, documentId: string) {
  return withTenant(tenantId, (tx) =>
    tx.kbChunk.findMany({
      where: { documentId },
      orderBy: { ordinal: 'asc' },
      select: { ordinal: true, headingPath: true, text: true, tokenCount: true, metadata: true, embeddingModel: true },
    }),
  );
}

export async function deleteDocument(tenantId: string, documentId: string) {
  const res = await withTenant(tenantId, (tx) => tx.kbDocument.deleteMany({ where: { id: documentId } }));
  if (res.count === 0) throw notFound('Document not found');
}
