import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { prisma } from '../db/prisma';
import { runEval } from './run';
import { evalDataset } from './types';

const pct = (n: number) => (Number.isNaN(n) ? 'n/a' : `${(n * 100).toFixed(0)}%`);

async function main() {
  const { values } = parseArgs({
    options: {
      tenant: { type: 'string' },
      file: { type: 'string' },
      k: { type: 'string', default: '5' },
      verbose: { type: 'boolean', default: false },
    },
  });
  if (!values.tenant || !values.file) {
    console.error('Usage: npm run eval -- --tenant <slug|id> --file evals/cases.json [--k 5] [--verbose]');
    process.exit(2);
  }
  const isUuid = /^[0-9a-f-]{36}$/i.test(values.tenant);
  const tenant = await prisma.tenant.findFirst({
    where: { OR: [{ slug: values.tenant }, ...(isUuid ? [{ id: values.tenant }] : [])] },
  });
  if (!tenant) {
    console.error(`Tenant "${values.tenant}" not found`);
    process.exit(2);
  }

  const dataset = evalDataset.parse(JSON.parse(readFileSync(values.file, 'utf8')));
  const r = await runEval(tenant.id, dataset, Number(values.k));

  console.log(`\nTenant: ${tenant.slug}   Embedding model: ${r.embeddingModel}   k=${r.k}`);
  console.log(`Cases: ${r.cases} (${r.answerable} answerable, ${r.unanswerable} unanswerable)\n`);
  console.log('Retrieval quality (answerable cases)');
  console.log('  mode      recall@k   MRR');
  for (const m of ['vector', 'keyword', 'hybrid'] as const) {
    console.log(`  ${m.padEnd(8)}  ${pct(r.modes[m].recallAtK).padEnd(9)}  ${r.modes[m].mrr.toFixed(3)}`);
  }
  const misses = r.modes.hybrid.misses;
  if (misses.length) console.log(`\nHybrid misses: ${misses.join('; ')}`);

  const g = r.gate;
  console.log('\nCoverage gate (cosine similarity of the top chunk)');
  if (g.answerableSimilarity) {
    console.log(`  answerable   : min ${g.answerableSimilarity.min.toFixed(3)}, median ${g.answerableSimilarity.median.toFixed(3)}`);
  }
  if (g.unanswerableSimilarity) {
    console.log(`  unanswerable : max ${g.unanswerableSimilarity.max.toFixed(3)}, median ${g.unanswerableSimilarity.median.toFixed(3)}`);
  }
  if (g.atCurrent) {
    console.log(`  current threshold ${g.atCurrent.threshold}: answers kept ${pct(g.atCurrent.coveredRate)}, no-answer refused ${pct(g.atCurrent.refusedRate)}`);
  }
  if (g.suggestedThreshold !== null && g.atSuggested) {
    console.log(`  suggested threshold ${g.suggestedThreshold}: answers kept ${pct(g.atSuggested.coveredRate)}, no-answer refused ${pct(g.atSuggested.refusedRate)}`);
    if (g.overlapping) console.log('  warning: some unanswerable questions score above some answerable ones; no threshold separates them perfectly.');
  } else {
    console.log('  add both answerable and unanswerable cases to get a threshold suggestion');
  }

  if (values.verbose) {
    console.log('\nPer case (hybrid rank of first relevant chunk, top similarity)');
    for (const o of r.outcomes) {
      const label = (o.case.id ?? o.case.question).slice(0, 60).padEnd(60);
      console.log(`  ${label} rank=${o.ranks.hybrid ?? '-'} sim=${o.topSimilarity?.toFixed(3) ?? '-'}${o.case.answerable ? '' : '  (unanswerable)'}`);
    }
  }
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
