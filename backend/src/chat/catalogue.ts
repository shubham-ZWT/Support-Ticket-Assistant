import type { Links } from './links';
import { kindLabel } from '../retrieval/recency';
import type { RetrievedChunk } from '../retrieval/types';

/**
 * "List the past 5 events" is a catalogue question: the titles, dates and addresses are already in the database. Writing
 * them out through a model adds cost and ways to fail (a cut-off sentence, a stray quote) and nothing else, so the
 * list is built here, from stored facts only.
 */

export interface CataloguePage {
  documentId: string;
  title: string;
  url: string;
  kind: string | null;
  publishedAt: string | null;
  summary: string | null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatDate(iso: string): string | null {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** The distinct pages behind date-selected chunks, in the order retrieval returned them (newest first). Pages without an address are skipped. */
export function pagesFromChunks(chunks: RetrievedChunk[]): CataloguePage[] {
  const seen = new Set<string>();
  const out: CataloguePage[] = [];
  for (const c of chunks) {
    if (seen.has(c.documentId) || !c.documentUrl) continue;
    seen.add(c.documentId);
    out.push({ documentId: c.documentId, title: c.documentTitle, url: c.documentUrl, kind: c.documentKind ?? null, publishedAt: c.documentPublishedAt ?? null, summary: c.documentSummary ?? null });
  }
  return out;
}

/** One line, cut at a word boundary so it never ends mid-word ("memor…"). */
const oneLine = (s: string, max = 200) => {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const at = cut.lastIndexOf(' ');
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:–-]+$/, '')}…`;
};

/** The reply and the links for a list of pages. `requested` is the number the customer asked for, when they gave one. */
export function renderPageList(kind: string, pages: CataloguePage[], requested?: number): { reply: string; links: Links } {
  const label = kindLabel(kind);
  const short = requested !== undefined && requested > pages.length;
  const head = short
    ? `Here are the ${pages.length} most recent ${label} we have, newest first. You asked for ${requested}, but that is all we have published.`
    : `Here are the ${pages.length} most recent ${label}, newest first:`;
  const lines = pages.map((p, i) => {
    const date = p.publishedAt ? formatDate(p.publishedAt) : null;
    const desc = p.summary?.trim() ? ` – ${oneLine(p.summary)}` : '';
    return `${i + 1}. **${p.title}**${date ? ` (published ${date})` : ''}${desc}`;
  });
  return {
    reply: `${head}\n\n${lines.join('\n')}\n\nYou can open any of them from the links below.`,
    links: { sources: pages.map((p) => ({ title: p.title, url: p.url, kind: p.kind })), suggestions: [] },
  };
}
