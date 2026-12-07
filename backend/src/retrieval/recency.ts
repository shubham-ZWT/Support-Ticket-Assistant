import { withTenant } from '../db/tenantContext';
import type { Hit } from './types';

/**
 * "Which was our latest event?" cannot be answered by similarity search: it returns the passages that look most like
 * the question, from any year, and nothing says which is newest. When a customer asks for the latest / newest / most
 * recent item of a KIND the site has (an event, a webinar, a blog post...), we go by publish date instead.
 *
 * Deliberately narrow: it needs both a recency word and a kind word. "What is your latest pricing?" has no kind, so it
 * stays an ordinary search.
 */

const RECENCY = /\b(latest|newest|most recent|recently|recent|last)\b/i;

/** What a customer calls it -> the `kind` stored from the sitemap name. */
const KIND_WORDS: [RegExp, string][] = [
  [/\bevents?\b/i, 'event'],
  [/\bwebinars?\b/i, 'webinar'],
  [/\be-?books?\b/i, 'ebook'],
  [/\bcase stud(?:y|ies)\b/i, 'case_studies'],
  [/\bpress releases?\b/i, 'press_releases'],
  [/\bnewsletters?\b/i, 'news_letters'],
  [/\b(?:blogs?|blog posts?|posts?|articles?)\b/i, 'post'],
  [/\bnews\b/i, 'news'],
];

export function detectRecency(query: string): { kind: string } | null {
  if (!RECENCY.test(query)) return null;
  const hit = KIND_WORDS.find(([re]) => re.test(query));
  return hit ? { kind: hit[1] } : null;
}

export interface RecentPage {
  title: string;
  publishedAt: string;
}

const PAGES = 3;
const CHUNKS_PER_PAGE = 2;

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

/**
 * The newest pages of one kind (by publish date), each with its opening passages. Empty when the site has none of
 * that kind or none carries a date, so the caller falls back to an ordinary search.
 */
export async function recentHits(tenantId: string, kind: string, queryVec: number[] | undefined, model: string): Promise<{ hits: Hit[]; pages: RecentPage[] }> {
  const q = queryVec ? `[${queryVec.join(',')}]` : null;
  const rows = await withTenant(tenantId, (tx) =>
    tx.$queryRaw<Row[]>`
      WITH newest AS (
        SELECT d.id, d.published_at FROM kb_documents d
        WHERE d.tenant_id = ${tenantId}::uuid AND d.status = 'ready' AND d.kind = ${kind} AND d.url IS NOT NULL AND d.published_at IS NOT NULL
        ORDER BY d.published_at DESC LIMIT ${PAGES}::int)
      SELECT c.id, c.document_id, d.title AS document_title, d.external_id AS document_filename, d.url AS document_url,
             d.kind AS document_kind, d.summary AS document_summary, d.published_at AS document_published_at,
             c.heading_path, c.text, c.token_count,
             CASE WHEN ${q}::text IS NOT NULL AND c.embedding_model = ${model} THEN (1 - (c.embedding <=> ${q}::vector))::float8 END AS similarity
      FROM newest n
      JOIN kb_documents d ON d.id = n.id
      JOIN kb_chunks c ON c.document_id = d.id AND c.chunk_type = 'content' AND c.ordinal < ${CHUNKS_PER_PAGE}::int
      ORDER BY n.published_at DESC, c.ordinal`,
  );

  const hits: Hit[] = rows.map((r) => ({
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
  }));
  const pages: RecentPage[] = [];
  for (const h of hits) if (h.documentPublishedAt && !pages.some((p) => p.title === h.documentTitle)) pages.push({ title: h.documentTitle, publishedAt: h.documentPublishedAt });
  return { hits, pages };
}

/** Said to the model and to the fact-checker, so "the latest" is a claim the sources really support. */
export function recencyNote(kind: string, pages: RecentPage[]): string {
  const label = kind.replace(/[_-]+/g, ' ');
  return `These sources are the ${pages.length} most recently published "${label}" pages on the website, newest first. Each shows the date its page was published.`;
}
