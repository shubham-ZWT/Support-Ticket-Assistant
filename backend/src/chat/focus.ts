import type { Links } from './links';
import type { RetrievedChunk } from '../retrieval/types';

/**
 * What a short follow-up ("that", "it", "the link for that") is most likely about. Used to stop the assistant asking
 * "which one do you mean?" when the conversation or the search results already make it clear.
 */
export interface Focus {
  /** Titles of the pages being discussed. A hint for resolving references, never a source of facts. */
  discussing: string[];
  /** The customer's meaning is settled: answer about it, do not ask which item they mean. */
  noClarify?: boolean;
}

/** One page has to beat the runner-up by this much similarity before it counts as "the" page. */
export const DOMINANCE_MARGIN = 0.08;

/** The pages the previous answer was built from (its cited pages). */
export const discussingFrom = (links: Links | null): string[] => (links?.sources ?? []).map((s) => s.title).slice(0, 3);

/**
 * The single page the search clearly points to, or null when several pages are about equally close. With one page in
 * the results it is that page.
 */
export function dominantDocument(chunks: Pick<RetrievedChunk, 'documentId' | 'documentTitle' | 'similarity'>[], margin = DOMINANCE_MARGIN): { documentId: string; title: string } | null {
  const best = new Map<string, { title: string; sim: number }>();
  for (const c of chunks) {
    if (c.similarity === null) continue;
    const cur = best.get(c.documentId);
    if (!cur || c.similarity > cur.sim) best.set(c.documentId, { title: c.documentTitle, sim: c.similarity });
  }
  const ranked = [...best.entries()].sort((a, b) => b[1].sim - a[1].sim);
  const [top, second] = ranked;
  if (!top) return null;
  if (second && top[1].sim - second[1].sim < margin) return null;
  return { documentId: top[0], title: top[1].title };
}

/** What a customer is told when the message is off topic: a way back in, not a dead end. */
export function declineReply(name: string, suggestedQuestions: string[]): string {
  const base = `I can only help with questions about ${name}.`;
  const examples = suggestedQuestions.map((q) => q.trim()).filter(Boolean).slice(0, 3);
  if (!examples.length) return `${base} What can I help you with today?`;
  return `${base} For example, you could ask: ${examples.map((q) => `"${q.replace(/[?.!]+$/, '')}?"`).join(', ')}.`;
}
