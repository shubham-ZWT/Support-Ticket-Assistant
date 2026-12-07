import { withTenant } from '../db/tenantContext';
import type { Hit } from './types';

interface Row {
  id: string;
  document_id: string;
  document_title: string;
  document_filename: string;
  document_url: string | null;
  document_kind: string | null;
  document_summary: string | null;
  document_published_at: Date | null;
  heading_path: string;
  text: string;
  token_count: number;
  similarity: number | null;
}

const toHit = (r: Row): Hit => ({
  id: r.id,
  documentId: r.document_id,
  documentTitle: r.document_title,
  documentFilename: r.document_filename,
  documentUrl: r.document_url,
  documentKind: r.document_kind,
  documentSummary: r.document_summary,
  documentPublishedAt: r.document_published_at ? new Date(r.document_published_at).toISOString() : null,
  headingPath: r.heading_path,
  text: r.text,
  tokenCount: r.token_count,
  similarity: r.similarity === null ? null : Number(r.similarity),
});

const vectorLiteral = (v: number[]) => `[${v.join(',')}]`;

/**
 * Builds an OR tsquery from a natural-language question. `websearch_to_tsquery` ANDs every term, so a
 * long question matches nothing. With OR, ts_rank_cd still ranks chunks matching more terms higher.
 * Only letters/digits survive, which makes the string safe to hand to to_tsquery.
 */
export function buildOrTsQuery(query: string, maxTerms = 32): string | null {
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, maxTerms);
  return terms.length ? terms.join(' | ') : null;
}

/**
 * Nearest chunks by cosine distance. Restricted to chunks embedded with `model`: vectors from different
 * models live in different spaces and must never be compared.
 *
 * Only `ready` documents have chunks (chunks are written in the same transaction that marks a document
 * ready), so no status join is needed in the hot path and the HNSW index can serve the ORDER BY directly.
 */
export function vectorSearch(tenantId: string, queryVec: number[], model: string, limit: number): Promise<Hit[]> {
  const q = vectorLiteral(queryVec);
  return withTenant(tenantId, async (tx) => {
    // The HNSW index is shared by all tenants. Iterative scans keep scanning until `limit` rows
    // survive the tenant/model filter, instead of returning too few rows for small tenants.
    await tx.$executeRaw`SELECT '[1]'::vector`; // loads the extension so its settings exist
    await tx.$executeRaw`SELECT set_config('hnsw.ef_search', '100', true), set_config('hnsw.iterative_scan', 'relaxed_order', true)`;
    const rows = await tx.$queryRaw<Row[]>`
      WITH hits AS MATERIALIZED (
        SELECT c.id, c.document_id, c.heading_path, c.text, c.token_count,
               c.embedding <=> ${q}::vector AS distance
        FROM kb_chunks c
        WHERE c.tenant_id = ${tenantId}::uuid AND c.embedding_model = ${model}
        ORDER BY c.embedding <=> ${q}::vector
        LIMIT ${limit}
      )
      SELECT h.id, h.document_id, d.title AS document_title, d.external_id AS document_filename, d.url AS document_url, d.kind AS document_kind, d.summary AS document_summary, d.published_at AS document_published_at,
             h.heading_path, h.text, h.token_count, (1 - h.distance)::float8 AS similarity
      FROM hits h JOIN kb_documents d ON d.id = h.document_id
      ORDER BY h.distance`; // relaxed_order can return slightly out of order; re-sort exactly
    return rows.map(toHit);
  });
}

/** Full-text search. When `queryVec` is given each hit also carries its cosine similarity. */
export function keywordSearch(
  tenantId: string,
  query: string,
  limit: number,
  opts: { queryVec?: number[]; model?: string } = {},
): Promise<Hit[]> {
  const tsq = buildOrTsQuery(query);
  if (!tsq) return Promise.resolve([]);
  const q = opts.queryVec ? vectorLiteral(opts.queryVec) : null;
  return withTenant(tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Row[]>`
      WITH hits AS MATERIALIZED (
        SELECT c.id, c.document_id, c.heading_path, c.text, c.token_count,
               ts_rank_cd(c.tsv, query.q, 32) AS rank,
               CASE WHEN ${q}::text IS NOT NULL AND c.embedding_model = ${opts.model ?? ''}
                    THEN (1 - (c.embedding <=> ${q}::vector))::float8 END AS similarity
        FROM kb_chunks c, to_tsquery('english', ${tsq}) AS query(q)
        WHERE c.tenant_id = ${tenantId}::uuid AND c.tsv @@ query.q
        ORDER BY rank DESC
        LIMIT ${limit}
      )
      SELECT h.id, h.document_id, d.title AS document_title, d.external_id AS document_filename, d.url AS document_url, d.kind AS document_kind, d.summary AS document_summary, d.published_at AS document_published_at,
             h.heading_path, h.text, h.token_count, h.similarity
      FROM hits h JOIN kb_documents d ON d.id = h.document_id
      ORDER BY h.rank DESC`;
    return rows.map(toHit);
  });
}

/**
 * Nearest chunks among pages whose address path matches `pathPattern` (a case-insensitive regex). Used for questions
 * whose answer lives on a conventional page (about, team, contact): their chunks are ranked by similarity to the
 * question, but only among those pages, so articles that merely use similar words cannot crowd them out.
 * Similarity is against the customer's own question, so it means the same thing as in every other search.
 */
export function pathSearch(tenantId: string, queryVec: number[], model: string, pathPattern: string, limit: number): Promise<Hit[]> {
  const q = vectorLiteral(queryVec);
  return withTenant(tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Row[]>`
      SELECT c.id, c.document_id, d.title AS document_title, d.external_id AS document_filename, d.url AS document_url, d.kind AS document_kind, d.summary AS document_summary, d.published_at AS document_published_at,
             c.heading_path, c.text, c.token_count, (1 - (c.embedding <=> ${q}::vector))::float8 AS similarity
      FROM kb_chunks c JOIN kb_documents d ON d.id = c.document_id
      WHERE c.tenant_id = ${tenantId}::uuid AND c.embedding_model = ${model} AND d.status = 'ready'
        AND regexp_replace(COALESCE(d.url, ''), '^https?://[^/]+', '') ~* ${pathPattern}
      ORDER BY c.embedding <=> ${q}::vector
      LIMIT ${limit}`;
    return rows.map(toHit);
  });
}
