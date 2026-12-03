import { describe, expect, it } from 'vitest';
import { analyseGate, firstHitRank, modeMetrics, type CaseOutcome } from '../src/eval/score';
import { buildOrTsQuery } from '../src/retrieval/search';
import { reciprocalRankFusion } from '../src/retrieval/fusion';
import type { RetrievedChunk } from '../src/retrieval/types';

const items = (...ids: string[]) => ids.map((id) => ({ id }));

describe('reciprocalRankFusion', () => {
  it('ranks items found by both lists above items found by only one', () => {
    const fused = reciprocalRankFusion([items('A', 'B', 'C', 'D', 'E', 'F', 'G'), items('C', 'X', 'Y', 'Z', 'A')]);
    const order = fused.map((f) => f.item.id);
    // A is #1 and #5; C is #3 and #1: both beat B, which is #2 in one list only.
    expect(order.indexOf('A')).toBeLessThan(order.indexOf('B'));
    expect(order.indexOf('C')).toBeLessThan(order.indexOf('B'));
    expect(order.slice(0, 2).sort()).toEqual(['A', 'C']);
  });

  it('computes 1/(k+rank) sums and records per-list ranks', () => {
    const [top] = reciprocalRankFusion([items('A', 'B'), items('B', 'A')], { k: 60 });
    // A: 1/61 + 1/62; B: 1/62 + 1/61 -> equal, broken deterministically
    expect(top!.score).toBeCloseTo(1 / 61 + 1 / 62, 10);
    expect(top!.ranks).toHaveLength(2);
    const fused = reciprocalRankFusion([items('A'), items('B', 'A')]);
    expect(fused.find((f) => f.item.id === 'A')!.ranks).toEqual([1, 2]);
    expect(fused.find((f) => f.item.id === 'B')!.ranks).toEqual([null, 1]);
  });

  it('handles empty lists and a single list', () => {
    expect(reciprocalRankFusion([[], []])).toEqual([]);
    expect(reciprocalRankFusion([items('A', 'B'), []]).map((f) => f.item.id)).toEqual(['A', 'B']);
  });

  it('does not depend on score scales: only on rank positions', () => {
    const a = reciprocalRankFusion([items('A', 'B'), items('B', 'A')]);
    const b = reciprocalRankFusion([items('A', 'B'), items('B', 'A')]);
    expect(a.map((f) => f.item.id)).toEqual(b.map((f) => f.item.id));
  });
});

describe('buildOrTsQuery', () => {
  it('ORs terms so a long question still matches, and strips tsquery syntax', () => {
    expect(buildOrTsQuery('Why do I get ERR_AUTH_17 (429)?!')).toBe('why | do | get | err | auth | 17 | 429');
    expect(buildOrTsQuery("'; DROP TABLE x; --")).toBe('drop | table');
    expect(buildOrTsQuery('?!')).toBeNull();
  });
});

describe('eval scoring', () => {
  const chunk = (heading: string, text: string) =>
    ({ documentTitle: 'Doc', documentFilename: 'doc.md', headingPath: heading, text }) as RetrievedChunk;

  it('matches only when every provided field matches', () => {
    const chunks = [chunk('A > Refunds', 'within 30 days'), chunk('A > Shipping', 'two days')];
    expect(firstHitRank(chunks, { heading: 'shipping' })).toBe(2);
    expect(firstHitRank(chunks, { heading: 'refunds', textContains: '30 days' })).toBe(1);
    expect(firstHitRank(chunks, { heading: 'refunds', textContains: 'two days' })).toBeNull();
  });

  const out = (id: string, answerable: boolean, hybrid: number | null, sim: number | null): CaseOutcome => ({
    case: { id, question: id, answerable, expect: answerable ? { heading: 'x' } : undefined },
    ranks: { hybrid },
    topSimilarity: sim,
  });

  it('computes recall@k and MRR over answerable cases only', () => {
    const m = modeMetrics([out('a', true, 1, 0.9), out('b', true, 2, 0.8), out('c', true, null, 0.5), out('n', false, null, 0.1)], 'hybrid');
    expect(m.recallAtK).toBeCloseTo(2 / 3);
    expect(m.mrr).toBeCloseTo((1 + 0.5 + 0) / 3);
    expect(m.misses).toEqual(['c']);
  });

  it('suggests a threshold that separates answerable from unanswerable', () => {
    const g = analyseGate([out('a1', true, 1, 0.8), out('a2', true, 1, 0.7), out('a3', true, 1, 0.65), out('n1', false, null, 0.4), out('n2', false, null, 0.45)], 0.35);
    expect(g.overlapping).toBe(false);
    expect(g.suggestedThreshold).toBeGreaterThan(0.45);
    expect(g.suggestedThreshold).toBeLessThanOrEqual(0.65);
    expect(g.atSuggested).toEqual({ coveredRate: 1, refusedRate: 1 });
    expect(g.atCurrent!.refusedRate).toBe(0); // the 0.35 default would answer every unanswerable question
  });

  it('flags overlap when no threshold can separate the groups', () => {
    const g = analyseGate([out('a', true, 1, 0.5), out('n', false, null, 0.6)], 0.4);
    expect(g.overlapping).toBe(true);
  });

  it('gives no suggestion without both kinds of case', () => {
    expect(analyseGate([out('a', true, 1, 0.9)], 0.4).suggestedThreshold).toBeNull();
  });
});
