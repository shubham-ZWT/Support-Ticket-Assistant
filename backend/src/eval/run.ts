import { getEmbeddingProvider } from '../llm/embeddings';
import { retrieve } from '../retrieval/retrieve';
import type { SearchMode } from '../retrieval/types';
import { getCurrentConfig } from '../tenants/tenant.service';
import { analyseGate, firstHitRank, modeMetrics, type CaseOutcome } from './score';
import type { EvalDataset } from './types';

const MODES: SearchMode[] = ['vector', 'keyword', 'hybrid'];

export async function runEval(tenantId: string, dataset: EvalDataset, k = 5) {
  const provider = getEmbeddingProvider();
  const config = await getCurrentConfig(tenantId);
  const outcomes: CaseOutcome[] = [];

  for (const c of dataset.cases) {
    if (c.answerable && !c.expect) throw new Error(`Case "${c.id ?? c.question}" is answerable but has no "expect"`);
    // Embed each question once and reuse it for all three modes.
    const queryVector = await provider.embedQuery(c.question);
    const ranks: CaseOutcome['ranks'] = {};
    let topSimilarity: number | null = null;
    for (const mode of MODES) {
      const r = await retrieve(tenantId, c.question, { mode, topK: k, queryVector, coverageThreshold: config.coverageThreshold });
      if (c.expect) ranks[mode] = firstHitRank(r.chunks, c.expect);
      if (mode === 'hybrid') topSimilarity = r.coverage.topSimilarity;
    }
    outcomes.push({ case: c, ranks, topSimilarity });
  }

  return {
    k,
    embeddingModel: provider.model,
    cases: outcomes.length,
    answerable: outcomes.filter((o) => o.case.answerable).length,
    unanswerable: outcomes.filter((o) => !o.case.answerable).length,
    modes: Object.fromEntries(MODES.map((m) => [m, modeMetrics(outcomes, m)])) as Record<
      SearchMode,
      ReturnType<typeof modeMetrics>
    >,
    gate: analyseGate(outcomes, config.coverageThreshold),
    outcomes,
  };
}
