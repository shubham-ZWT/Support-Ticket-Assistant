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

const RECENCY = /\b(latest|newest|most recent|recently|recent|last|past|previous)\b/i;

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

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const NUM = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)';
const COUNT_BEFORE = new RegExp(`\\b(?:past|last|previous|recent|latest|newest|top)\\s+${NUM}\\b`, 'i');
const COUNT_AFTER = new RegExp(`\\b${NUM}\\s+(?:most\\s+)?(?:recent|latest|newest|past|previous|last)\\b`, 'i');
const PLURAL_KIND = /\b(events|webinars|ebooks?|e-books|case studies|press releases|newsletters|blogs|blog posts|posts|articles)\b/i;

/** How many pages a "latest" question wants: the number asked for, else a handful for a plural ("past events"), else a few to compare. */
export const DEFAULT_PAGES = 3;
export const PLURAL_PAGES = 5;
export const MAX_PAGES = 10;

function requestedCount(query: string): number | null {
  const m = COUNT_BEFORE.exec(query) ?? COUNT_AFTER.exec(query);
  if (!m) return null;
  const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : NUMBER_WORDS[m[1]!.toLowerCase()];
  return n && n > 0 ? n : null;
}

/** How a page kind reads in a sentence ("the 5 most recent events"). */
const KIND_LABELS: Record<string, string> = { event: 'events', webinar: 'webinars', ebook: 'ebooks', case_studies: 'case studies', press_releases: 'press releases', news_letters: 'newsletters', post: 'blog posts', news: 'news items' };
export const kindLabel = (kind: string): string => KIND_LABELS[kind] ?? `${kind.replace(/[_-]+/g, ' ')} pages`;

export function detectRecency(query: string): { kind: string; count: number; asked: number | null; list: boolean } | null {
  if (!RECENCY.test(query)) return null;
  const hit = KIND_WORDS.find(([re]) => re.test(query));
  if (!hit) return null;
  const asked = requestedCount(query);
  const count = Math.min(MAX_PAGES, asked ?? (PLURAL_KIND.test(query) ? PLURAL_PAGES : DEFAULT_PAGES));
  // A list is wanted when a number above one is asked for, or the kind is plural ("the latest events").
  const list = (asked !== null && asked > 1) || PLURAL_KIND.test(query);
  return { kind: hit[1], count, asked, list };
}

export interface RecentPage {
  title: string;
  publishedAt: string;
}

/** Two opening passages per page for a short list; one each for a long list, so the context stays small. */
const chunksPerPage = (pages: number) => (pages > 3 ? 1 : 2);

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
export async function recentHits(tenantId: string, kind: string, queryVec: number[] | undefined, model: string, pageCount: number = DEFAULT_PAGES): Promise<{ hits: Hit[]; pages: RecentPage[] }> {
  const perPage = chunksPerPage(pageCount);
  const q = queryVec ? `[${queryVec.join(',')}]` : null;
  const rows = await withTenant(tenantId, (tx) =>
    tx.$queryRaw<Row[]>`
      WITH newest AS (
        SELECT d.id, d.published_at FROM kb_documents d
        WHERE d.tenant_id = ${tenantId}::uuid AND d.status = 'ready' AND d.kind = ${kind} AND d.url IS NOT NULL AND d.published_at IS NOT NULL
        ORDER BY d.published_at DESC LIMIT ${pageCount}::int)
      SELECT c.id, c.document_id, d.title AS document_title, d.external_id AS document_filename, d.url AS document_url,
             d.kind AS document_kind, d.summary AS document_summary, d.published_at AS document_published_at,
             c.heading_path, c.text, c.token_count,
             CASE WHEN ${q}::text IS NOT NULL AND c.embedding_model = ${model} THEN (1 - (c.embedding <=> ${q}::vector))::float8 END AS similarity
      FROM newest n
      JOIN kb_documents d ON d.id = n.id
      JOIN kb_chunks c ON c.document_id = d.id AND c.chunk_type = 'content' AND c.ordinal < ${perPage}::int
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
export function recencyNote(kind: string, pages: RecentPage[], requested?: number): string {
  const label = kind.replace(/[_-]+/g, ' ');
  const short = requested && requested > pages.length ? ` The customer asked for ${requested}, but the website has only ${pages.length} dated "${label}" pages.` : '';
  return `These sources are the ${pages.length} most recently published "${label}" pages on the website, newest first. Each shows the date its page was published.${short}`;
}
