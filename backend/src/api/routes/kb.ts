import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { detectKind, SUPPORTED_EXTENSIONS } from '../../ingest/parsers';
import * as ingest from '../../ingest/ingest.service';
import { badRequest } from '../../lib/errors';
import { retrieve } from '../../retrieval/retrieve';
import { heavyLimit } from '../middleware/rateLimit';
import { kbWebRouter } from './kbWeb';
import { getTenant } from '../../tenants/tenant.service';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 10 },
});

const tenantParam = z.object({ id: z.string().uuid() });
const docParams = z.object({ id: z.string().uuid(), docId: z.string().uuid() });
const jobParams = z.object({ id: z.string().uuid(), jobId: z.string().uuid() });

/** Mounted under /admin/tenants/:id/kb (admin-authenticated). */
export const kbRouter = Router({ mergeParams: true });

// Website (sitemap) knowledge sources.
kbRouter.use('/web', kbWebRouter);

function readFiles(files: Express.Multer.File[] | undefined) {
  if (!files?.length) throw badRequest(`Attach at least one file as form field "files". Supported: ${SUPPORTED_EXTENSIONS.join(', ')}`);
  return files.map((f) => {
    // Validate every file up front so a bad one rejects the request before anything is queued.
    detectKind(f.originalname, f.buffer);
    return { filename: f.originalname, buffer: f.buffer };
  });
}

kbRouter.post('/documents', heavyLimit, upload.array('files', 10), async (req, res) => {
  const { id } = tenantParam.parse(req.params);
  await getTenant(id);
  const files = readFiles(req.files as Express.Multer.File[] | undefined);
  const jobs = await ingest.enqueueIngestion(id, files);
  res.status(202).json({ jobs: jobs.map((j) => ({ id: j.id, filename: j.filename, status: j.status })) });
});

/** Parse + chunk without embedding or storing. Use it to tune a document before ingesting it. */
kbRouter.post('/preview', heavyLimit, upload.single('file'), async (req, res) => {
  const { id } = tenantParam.parse(req.params);
  await getTenant(id);
  const [file] = readFiles(req.file ? [req.file] : undefined);
  const { parsed, chunks } = await ingest.parseAndChunk(file!.filename, file!.buffer);
  res.json({
    title: parsed.title,
    warnings: parsed.warnings,
    chunkCount: chunks.length,
    chunks: chunks.map((c) => ({ ordinal: c.ordinal, headingPath: c.headingPath, tokens: c.tokenCount, metadata: c.metadata, text: c.text })),
    markdown: req.query.markdown === 'true' ? parsed.markdown : undefined,
  });
});

const searchBody = z.object({
  query: z.string().trim().min(1).max(2000),
  mode: z.enum(['hybrid', 'vector', 'keyword']).default('hybrid'),
  topK: z.number().int().min(1).max(20).default(5),
  coverageThreshold: z.number().min(0).max(1).optional(),
});

/** Debug/inspection: shows exactly what retrieval returns (ranks per search, fused score, similarity, coverage). */
kbRouter.post('/search', heavyLimit, async (req, res) => {
  const { id } = tenantParam.parse(req.params);
  await getTenant(id);
  const { query, ...opts } = searchBody.parse(req.body);
  const result = await retrieve(id, query, opts);
  res.json({
    ...result,
    chunks: result.chunks.map((c) => ({ ...c, text: c.text.length > 600 ? `${c.text.slice(0, 600)}…` : c.text })),
  });
});

kbRouter.get('/documents', async (req, res) => {
  const { id } = tenantParam.parse(req.params);
  res.json(await ingest.listDocuments(id));
});

kbRouter.get('/documents/:docId/chunks', async (req, res) => {
  const { id, docId } = docParams.parse(req.params);
  res.json(await ingest.listChunks(id, docId));
});

kbRouter.delete('/documents/:docId', async (req, res) => {
  const { id, docId } = docParams.parse(req.params);
  await ingest.deleteDocument(id, docId);
  res.status(204).end();
});

kbRouter.get('/jobs', async (req, res) => {
  const { id } = tenantParam.parse(req.params);
  res.json(await ingest.listJobs(id));
});

kbRouter.get('/jobs/:jobId', async (req, res) => {
  const { id, jobId } = jobParams.parse(req.params);
  res.json(await ingest.getJob(id, jobId));
});
