import { logger } from '../lib/logger';
import { getEmbeddingProvider } from '../llm/embeddings';
import { recordEmbeddingUsage } from '../usage/collector';
import { getCurrentConfig } from '../tenants/tenant.service';
import { reciprocalRankFusion } from './fusion';
import { detectRecency, recentHits } from './recency';
import { detectFacet, stripBrand } from './queryShaping';
import { keywordSearch, pathSearch, vectorSearch } from './search';
import type { Coverage, Hit, RelatedPage, RetrievalResult, RetrievedChunk, SearchMode } from './types';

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
  /** The tenant's name: lets the search ignore it (see queryShaping). Omit to search the question as typed. */
  brandName?: string;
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
  // Extra lists, only when the question calls for them: a keyword search without the brand name, and a search
  // restricted to the pages that conventionally answer company questions (about, team, contact).
  const topicQuery = options.brandName ? stripBrand(query, options.brandName) : null;
  const facet = mode === 'keyword' ? null : detectFacet(query);
  const keywordText = topicQuery || facet ? `${topicQuery ?? query} ${facet?.extraTerms ?? ''}`.trim() : null;
  const [vectorHits, keywordHits, topicHits, facetHits] = await Promise.all([
    mode === 'keyword' ? [] : timed(() => vectorSearch(tenantId, queryVec as number[], provider.model, candidates), (ms) => (vectorMs = ms)),
    mode === 'vector' ? [] : timed(() => keywordSearch(tenantId, query, candidates, { queryVec, model: provider.model }), (ms) => (keywordMs = ms)),
    mode === 'vector' || !keywordText ? [] : keywordSearch(tenantId, keywordText, candidates, { queryVec, model: provider.model }),
    facet && queryVec ? pathSearch(tenantId, queryVec, provider.model, facet.pathPattern, 8) : [],
  ]);
  const searchMs = Date.now() - tSearch;

  // 3. fuse
  const tFuse = Date.now();
  let ranked: RetrievedChunk[];
  if (mode === 'vector') ranked = vectorHits.map((h, i) => asChunk(h, i + 1, null, 1 / (60 + i + 1)));
  else if (mode === 'keyword') ranked = keywordHits.map((h, i) => asChunk(h, null, i + 1, 1 / (60 + i + 1)));
  else {
    ranked = reciprocalRankFusion([vectorHits, keywordHits, topicHits, facetHits], { weights: [1, 1, 1, 1.5] }).map((f) =>
      asChunk(f.item, f.ranks[0] ?? null, f.ranks[1] ?? null, f.score),
    );
  }

  const fuseMs = Date.now() - tFuse;

  // Pages (documents) behind ALL the candidates, not only the few chunks the model will read: a page can deserve a
  // "further reading" link even when none of its chunks made the cut for the answer.
  const pages = new Map<string, RelatedPage>();
  for (const c of ranked) {
    if (!c.documentUrl || c.similarity === null) continue;
    const have = pages.get(c.documentId);
    if (!have || c.similarity > have.similarity) {
      pages.set(c.documentId, { documentId: c.documentId, title: c.documentTitle, url: c.documentUrl, kind: c.documentKind ?? null, summary: c.documentSummary ?? null, similarity: c.similarity });
    }
  }
  const related = [...pages.values()].sort((a, b) => b.similarity - a.similarity).slice(0, 12);

  // 3b. "the latest event": similarity cannot tell which page is newest, so those pages are chosen by publish date.
  let recency: RetrievalResult['recency'] = null;
  const recent = mode === 'keyword' ? null : detectRecency(query);
  if (recent) {
    const found = await recentHits(tenantId, recent.kind, queryVec, provider.model, recent.count);
    if (found.hits.length) {
      recency = { kind: recent.kind, pages: found.pages, ...(recent.asked ? { requested: recent.asked } : {}), ...(recent.list ? { list: true } : {}) };
      ranked = found.hits.map((h, i) => asChunk(h, null, null, 1 / (60 + i + 1)));
    }
  }

  // 4. take topK within the token budget (always keep at least the best chunk)
  const chunks: RetrievedChunk[] = [];
  let tokens = 0;
  const seenDocs = new Set<string>();
  for (const c of ranked) {
    if (chunks.length >= (recency ? ranked.length : topK)) break;
    // A list of pages must keep every page: the budget may trim a page's extra passages, never drop the page itself.
    const firstOfPage = recency && !seenDocs.has(c.documentId);
    if (chunks.length > 0 && tokens + c.tokenCount > maxContextTokens && !firstOfPage) continue;
    chunks.push(c);
    seenDocs.add(c.documentId);
    tokens += c.tokenCount;
  }

  // 5. coverage gate: raw cosine similarity, NOT the fused score. RRF is purely relative, so the
  // best chunk always scores "well" even when nothing in the KB is relevant.
  const sims = chunks.map((c) => c.similarity).filter((s): s is number => s !== null);
  const topSimilarity = sims.length ? Math.max(...sims) : null;
  const coverage: Coverage = {
    topSimilarity,
    threshold,
    // Pages chosen by publish date answer "the latest X" by construction; how much they resemble the wording is beside the point.
    covered: recency ? chunks.length > 0 : mode === 'keyword' ? chunks.length > 0 : topSimilarity !== null && topSimilarity >= threshold,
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
      candidates: { vector: vectorHits.length, keyword: keywordHits.length, topic: topicHits.length, facet: facet ? { name: facet.name, hits: facetHits.length } : null },
      returned: chunks.length,
      documents: new Set(chunks.map((c) => c.documentId)).size,
      contextTokens: tokens,
      topSimilarity: topSimilarity === null ? null : Number(topSimilarity.toFixed(3)),
      threshold,
      covered: coverage.covered,
      recency: recency ? { kind: recency.kind, pages: recency.pages.length } : null,
    },
    `retrieval ${timings.totalMs}ms (embed ${embedMs}, vector ${vectorMs}, keyword ${keywordMs}) covered=${coverage.covered}`,
  );

  return {
    query,
    mode,
    chunks,
    recency,
    related,
    coverage,
    embeddingModel: provider.model,
    timings,
  };
}
