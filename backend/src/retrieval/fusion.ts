/**
 * Reciprocal Rank Fusion: merges ranked lists using only rank positions, so lists with
 * incomparable score scales (cosine similarity vs ts_rank) can be combined without normalisation.
 *
 *   score(item) = sum over lists of 1 / (k + rank)      (rank is 1-based)
 *
 * k = 60 is the standard constant from the original paper; it damps the advantage of rank 1.
 */
export const RRF_K = 60;

export interface Fused<T> {
  item: T;
  score: number;
  /** 1-based rank of the item in each input list (null where absent), in input order. */
  ranks: (number | null)[];
}

export function reciprocalRankFusion<T extends { id: string }>(
  lists: T[][],
  { k = RRF_K, weights }: { k?: number; weights?: number[] } = {},
): Fused<T>[] {
  const merged = new Map<string, Fused<T>>();
  lists.forEach((list, li) => {
    const weight = weights?.[li] ?? 1;
    list.forEach((item, idx) => {
      const rank = idx + 1;
      let entry = merged.get(item.id);
      if (!entry) {
        entry = { item, score: 0, ranks: lists.map(() => null) };
        merged.set(item.id, entry);
      }
      entry.score += weight / (k + rank);
      entry.ranks[li] = rank;
    });
  });
  // Ties (equal fused score) are broken by the best individual rank, then id, for stable output.
  return [...merged.values()].sort(
    (a, b) =>
      b.score - a.score ||
      Math.min(...a.ranks.map((r) => r ?? Infinity)) - Math.min(...b.ranks.map((r) => r ?? Infinity)) ||
      a.item.id.localeCompare(b.item.id),
  );
}
