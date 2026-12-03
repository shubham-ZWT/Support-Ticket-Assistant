import type { RetrievedChunk, SearchMode } from '../retrieval/types';
import type { EvalCase, Expectation } from './types';

export function matches(
  chunk: Pick<RetrievedChunk, 'documentTitle' | 'documentFilename' | 'headingPath' | 'text'>,
  e: Expectation,
): boolean {
  const has = (hay: string, needle?: string) => !needle || hay.toLowerCase().includes(needle.toLowerCase());
  return (
    (!e.document || has(chunk.documentTitle, e.document) || has(chunk.documentFilename, e.document)) &&
    has(chunk.headingPath, e.heading) &&
    has(chunk.text, e.textContains)
  );
}

/** 1-based rank of the first matching chunk, or null. */
export function firstHitRank(chunks: RetrievedChunk[], e: Expectation): number | null {
  const i = chunks.findIndex((c) => matches(c, e));
  return i === -1 ? null : i + 1;
}

export interface CaseOutcome {
  case: EvalCase;
  /** Per search mode: rank of the first relevant chunk (null = miss). Only for answerable cases. */
  ranks: Partial<Record<SearchMode, number | null>>;
  /** Top cosine similarity from the hybrid run: input to the coverage-gate analysis. */
  topSimilarity: number | null;
}

export interface ModeMetrics {
  recallAtK: number;
  mrr: number;
  misses: string[];
}

export function modeMetrics(outcomes: CaseOutcome[], mode: SearchMode): ModeMetrics {
  const scored = outcomes.filter((o) => o.case.answerable && o.case.expect);
  if (!scored.length) return { recallAtK: 0, mrr: 0, misses: [] };
  let hits = 0;
  let rr = 0;
  const misses: string[] = [];
  for (const o of scored) {
    const rank = o.ranks[mode] ?? null;
    if (rank) {
      hits++;
      rr += 1 / rank;
    } else misses.push(o.case.id ?? o.case.question);
  }
  return { recallAtK: hits / scored.length, mrr: rr / scored.length, misses };
}

export interface GateAnalysis {
  /** Threshold maximising (answerable-covered rate + unanswerable-refused rate) / 2. */
  suggestedThreshold: number | null;
  atSuggested: { coveredRate: number; refusedRate: number } | null;
  atCurrent: { threshold: number; coveredRate: number; refusedRate: number } | null;
  answerableSimilarity: { min: number; median: number } | null;
  unanswerableSimilarity: { max: number; median: number } | null;
  /** True when some unanswerable question scores above some answerable one: no threshold separates them. */
  overlapping: boolean;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};

/**
 * Sweeps candidate thresholds over the observed top-similarities. The gate is "covered if topSimilarity >= t".
 * An answerable question is correct when covered; an unanswerable one is correct when refused.
 */
export function analyseGate(outcomes: CaseOutcome[], currentThreshold: number): GateAnalysis {
  const sim = (o: CaseOutcome) => o.topSimilarity ?? -1;
  const ans = outcomes.filter((o) => o.case.answerable).map(sim);
  const unans = outcomes.filter((o) => !o.case.answerable).map(sim);
  const rates = (t: number) => ({
    coveredRate: ans.length ? ans.filter((s) => s >= t).length / ans.length : NaN,
    refusedRate: unans.length ? unans.filter((s) => s < t).length / unans.length : NaN,
  });

  const out: GateAnalysis = {
    suggestedThreshold: null,
    atSuggested: null,
    atCurrent: ans.length && unans.length ? { threshold: currentThreshold, ...rates(currentThreshold) } : null,
    answerableSimilarity: ans.length ? { min: Math.min(...ans), median: median(ans) } : null,
    unanswerableSimilarity: unans.length ? { max: Math.max(...unans), median: median(unans) } : null,
    overlapping: ans.length > 0 && unans.length > 0 && Math.max(...unans) >= Math.min(...ans),
  };
  if (!ans.length || !unans.length) return out;

  // Candidate thresholds: midpoints between consecutive distinct observed similarities.
  const all = [...new Set([...ans, ...unans])].sort((a, b) => a - b);
  const candidates = all.slice(1).map((v, i) => (v + (all[i] as number)) / 2);
  let best = { t: currentThreshold, score: -1 };
  for (const t of candidates) {
    const r = rates(t);
    const score = (r.coveredRate + r.refusedRate) / 2;
    if (score > best.score) best = { t, score };
  }
  out.suggestedThreshold = Math.round(best.t * 1000) / 1000;
  out.atSuggested = rates(best.t);
  return out;
}
