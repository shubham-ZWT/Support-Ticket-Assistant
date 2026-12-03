import { logger } from '../lib/logger';
import { getEmbeddingProvider } from '../llm/embeddings';
import { recordEmbeddingUsage } from '../usage/collector';
import { getCurrentConfig } from '../tenants/tenant.service';
import { reciprocalRankFusion } from './fusion';
import { keywordSearch, vectorSearch } from './search';
import type { Coverage, Hit, RetrievalResult, RetrievedChunk, SearchMode } from './types';

export interface RetrieveOptions {
  mode?: SearchMode;
  /** Chunks returned to the caller (what the generator will see). */
  topK?: number;
  /** Candidates fetched from each search before fusion. */
  candidates?: number;
  /** Overrides the tenant's configured coverage threshold (used by the eval harness). */
  coverageThreshold?: number;
  /** Cap on total tokens of returned chunks, so a prompt never blows its budget. */
  maxContextTokens?: number;
  /** Precomputed query embedding, to avoid re-embedding the same question (eval harness). */
  queryVector?: number[];
}

const DEFAULTS = { mode: 'hybrid' as SearchMode, topK: 5, candidates: 20, maxContextTokens: 3000 };

const asChunk = (h: Hit, v: number | null, k: number | null, score: number): RetrievedChunk => ({
  ...h,
  vectorRank: v,
  keywordRank: k,
  fusedScore: score,
});

export async function retrieve(tenantId: string, query: string, options: RetrieveOptions = {}): Promise<RetrievalResult> {
  const t0 = Date.now();
  const { mode, topK, candidates, maxContextTokens } = { ...DEFAULTS, ...options };
  const provider = getEmbeddingProvider();

  const threshold = options.coverageThreshold ?? (await getCurrentConfig(tenantId)).coverageThreshold;

  // 1. embed the query (asymmetric "query" mode); not needed for pure keyword search
  let queryVec = options.queryVector;
  const tEmbed = Date.now();
  if (!queryVec && mode !== 'keyword') {
    queryVec = await provider.embedQuery(query);
    await recordEmbeddingUsage(tenantId, { purpose: 'query', model: provider.model, texts: [query] });
  }
  const embedMs = Date.now() - tEmbed;

  // 2. run both searches in parallel (two connections)
  const tSearch = Date.now();
  let vectorMs = 0;
  let keywordMs = 0;
  const timed = async <T>(run: () => Promise<T>, set: (ms: number) => void): Promise<T> => {
    const t = Date.now();
    try {
      return await run();
    } finally {
      set(Date.now() - t);
    }
  };
  const [vectorHits, keywordHits] = await Promise.all([
    mode === 'keyword' ? [] : timed(() => vectorSearch(tenantId, queryVec as number[], provider.model, candidates), (ms) => (vectorMs = ms)),
    mode === 'vector' ? [] : timed(() => keywordSearch(tenantId, query, candidates, { queryVec, model: provider.model }), (ms) => (keywordMs = ms)),
  ]);
  const searchMs = Date.now() - tSearch;

  // 3. fuse
  const tFuse = Date.now();
  let ranked: RetrievedChunk[];
  if (mode === 'vector') ranked = vectorHits.map((h, i) => asChunk(h, i + 1, null, 1 / (60 + i + 1)));
  else if (mode === 'keyword') ranked = keywordHits.map((h, i) => asChunk(h, null, i + 1, 1 / (60 + i + 1)));
  else {
    ranked = reciprocalRankFusion([vectorHits, keywordHits]).map((f) =>
      asChunk(f.item, f.ranks[0] ?? null, f.ranks[1] ?? null, f.score),
    );
  }

  const fuseMs = Date.now() - tFuse;

  // 4. take topK within the token budget (always keep at least the best chunk)
  const chunks: RetrievedChunk[] = [];
  let tokens = 0;
  for (const c of ranked) {
    if (chunks.length >= topK) break;
    if (chunks.length > 0 && tokens + c.tokenCount > maxContextTokens) continue;
    chunks.push(c);
    tokens += c.tokenCount;
  }

  // 5. coverage gate: raw cosine similarity, NOT the fused score. RRF is purely relative, so the
  // best chunk always scores "well" even when nothing in the KB is relevant.
  const sims = chunks.map((c) => c.similarity).filter((s): s is number => s !== null);
  const topSimilarity = sims.length ? Math.max(...sims) : null;
  const coverage: Coverage = {
    topSimilarity,
    threshold,
    covered: mode === 'keyword' ? chunks.length > 0 : topSimilarity !== null && topSimilarity >= threshold,
  };

  const timings = { embedMs, searchMs, totalMs: Date.now() - t0, vectorMs, keywordMs, fuseMs };
  // No query text here: the platform never stores customer messages. The eval harness passes a precomputed
  // vector and calls this in a loop, so it logs at debug to stay quiet.
  logger[options.queryVector ? 'debug' : 'info'](
    {
      event: 'retrieval',
      tenantId,
      mode,
      embeddingModel: provider.model,
      queryChars: query.length,
      ...timings,
      candidates: { vector: vectorHits.length, keyword: keywordHits.length },
      returned: chunks.length,
      documents: new Set(chunks.map((c) => c.documentId)).size,
      contextTokens: tokens,
      topSimilarity: topSimilarity === null ? null : Number(topSimilarity.toFixed(3)),
      threshold,
      covered: coverage.covered,
    },
    `retrieval ${timings.totalMs}ms (embed ${embedMs}, vector ${vectorMs}, keyword ${keywordMs}) covered=${coverage.covered}`,
  );

  return {
    query,
    mode,
    chunks,
    coverage,
    embeddingModel: provider.model,
    timings,
  };
}
