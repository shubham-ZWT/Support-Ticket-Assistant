export interface Turn {
  role: 'user' | 'assistant';
  content: string;
}

/** What the pipeline knows about earlier turns: a rolling summary of old ones plus the recent ones verbatim. */
export interface History {
  summary: string;
  turns: Turn[];
}

export const EMPTY_HISTORY: History = { summary: '', turns: [] };

/** Recent turns kept verbatim in the prompt. When more accumulate, the oldest are folded into the summary. */
export const MAX_VERBATIM_TURNS = 12;
/** How many turns survive verbatim after a summarisation pass. */
export const KEEP_AFTER_SUMMARY = 6;
/** Each historic turn is clipped so a long paste cannot blow the prompt budget. */
const MAX_TURN_CHARS = 1200;

export const hasHistory = (h: History) => h.turns.length > 0 || h.summary.trim() !== '';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * History as API messages. The API requires the first message to be from the user, so a window that
 * happens to start on an assistant turn drops it.
 */
export function toApiMessages(turns: Turn[]): Turn[] {
  const clipped = turns.map((t) => ({ role: t.role, content: clip(t.content, MAX_TURN_CHARS) }));
  const firstUser = clipped.findIndex((t) => t.role === 'user');
  return firstUser === -1 ? [] : clipped.slice(firstUser);
}

/** Plain-text transcript for the small helper prompts (rewrite, classify context, summaries). */
export function transcript(turns: Turn[], perTurnChars = 500): string {
  return turns.map((t) => `${t.role === 'user' ? 'Customer' : 'Assistant'}: ${clip(t.content, perTurnChars)}`).join('\n');
}
