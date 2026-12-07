import type { VerifiedCitation } from '../guardrails/outputChecks';
import type { RelatedPage, RetrievedChunk } from '../retrieval/types';

/**
 * Links shown under an answer. Every address comes from the database (a crawled page's own URL); the model never
 * writes one, so it cannot invent a link. Two different things:
 *
 *  - sources:     the pages the answer was actually built from (its verified citations);
 *  - suggestions: other pages worth reading about the same question, that the answer did NOT cite.
 */

export interface PageLink {
  title: string;
  url: string;
  kind: string | null;
}

export interface PageSuggestion extends PageLink {
  /** One line on what the page is about (its meta description), when the site has one. */
  description: string | null;
}

export interface Links {
  sources: PageLink[];
  suggestions: PageSuggestion[];
}

export const NO_LINKS: Links = { sources: [], suggestions: [] };

/** Kinds never suggested as reading: job listings expire and are rarely what a customer's question is about. */
const NOT_SUGGESTED_KINDS = new Set(['careers']);

export const MAX_SOURCES = 4;
export const MAX_SUGGESTIONS = 3;
/** A suggestion must be nearly as relevant as the best match, so a weak page never rides along. */
const RELATIVE_MARGIN = 0.12;

/** The pages behind an answer: its verified citations, one entry per page, in the order cited. */
export function pickSources(citations: VerifiedCitation[], chunks: RetrievedChunk[]): PageLink[] {
  const byChunk = new Map(chunks.map((c) => [c.id, c]));
  const seen = new Set<string>();
  const out: PageLink[] = [];
  for (const cit of citations) {
    const chunk = byChunk.get(cit.chunkId);
    if (!chunk?.documentUrl || seen.has(chunk.documentId)) continue;
    seen.add(chunk.documentId);
    out.push({ title: chunk.documentTitle, url: chunk.documentUrl, kind: chunk.documentKind ?? null });
    if (out.length >= MAX_SOURCES) break;
  }
  return out;
}

/**
 * Pages worth reading next. They must clear the tenant's coverage threshold AND sit close to the best match, must not
 * already be a source, and are limited to a few. Returns nothing rather than a weak guess.
 */
export function pickSuggestions(opts: {
  related: RelatedPage[];
  /** Documents the answer already cites. */
  excludeDocumentIds: Set<string>;
  threshold: number;
  topSimilarity: number | null;
  max?: number;
}): PageSuggestion[] {
  const top = opts.topSimilarity ?? opts.related[0]?.similarity ?? 0;
  const floor = Math.max(opts.threshold, top - RELATIVE_MARGIN);
  const out: PageSuggestion[] = [];
  const seenUrls = new Set<string>();
  for (const p of opts.related) {
    if (opts.excludeDocumentIds.has(p.documentId) || seenUrls.has(p.url)) continue;
    if (p.kind && NOT_SUGGESTED_KINDS.has(p.kind)) continue;
    if (p.similarity < floor) continue;
    seenUrls.add(p.url);
    out.push({ title: p.title, url: p.url, kind: p.kind, description: p.summary ? p.summary.replace(/\s+/g, ' ').trim().slice(0, 200) : null });
    if (out.length >= (opts.max ?? MAX_SUGGESTIONS)) break;
  }
  return out;
}

/** Marks a link as coming from the chat, so the site owner sees it in their analytics. Existing parameters are kept. */
export function withUtm(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return url;
    if (!u.searchParams.has('utm_source')) u.searchParams.set('utm_source', 'support_assistant');
    if (!u.searchParams.has('utm_medium')) u.searchParams.set('utm_medium', 'chat');
    return u.toString();
  } catch {
    return url;
  }
}

/** What a customer's browser receives: the same links, tagged. */
export function forCustomer(links: Links): Links {
  return {
    sources: links.sources.map((l) => ({ ...l, url: withUtm(l.url) })),
    suggestions: links.suggestions.map((l) => ({ ...l, url: withUtm(l.url) })),
  };
}
