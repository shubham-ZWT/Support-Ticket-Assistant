import { prisma } from '../db/prisma';
import { sendBudgetAlert } from './alerts';
import { monthStart } from './period';

/**
 * Adds a call's cost to the tenant's running total for this month in one atomic statement, so concurrent chats never
 * lose an update, then sends the 80% / 100% alerts the first time each is crossed.
 */
type Tally = { costMicros: number; inputTokens: number; outputTokens: number };

export async function recordSpend(tenantId: string, add: { platform: Tally; own: Tally; isTest: boolean }): Promise<void> {
  const month = monthStart();
  const p = add.platform;
  const o = add.own;
  const rows = await prisma.$queryRaw<{ cost_micros: bigint }[]>`
    INSERT INTO tenant_spend_monthly (tenant_id, month, cost_micros, test_cost_micros, input_tokens, output_tokens, own_cost_micros, own_input_tokens, own_output_tokens)
    VALUES (${tenantId}::uuid, ${month}::date, ${p.costMicros}::bigint, ${add.isTest ? p.costMicros : 0}::bigint, ${p.inputTokens}::bigint, ${p.outputTokens}::bigint, ${o.costMicros}::bigint, ${o.inputTokens}::bigint, ${o.outputTokens}::bigint)
    ON CONFLICT (tenant_id, month) DO UPDATE SET
      cost_micros = tenant_spend_monthly.cost_micros + EXCLUDED.cost_micros,
      test_cost_micros = tenant_spend_monthly.test_cost_micros + EXCLUDED.test_cost_micros,
      input_tokens = tenant_spend_monthly.input_tokens + EXCLUDED.input_tokens,
      output_tokens = tenant_spend_monthly.output_tokens + EXCLUDED.output_tokens,
      own_cost_micros = tenant_spend_monthly.own_cost_micros + EXCLUDED.own_cost_micros,
      own_input_tokens = tenant_spend_monthly.own_input_tokens + EXCLUDED.own_input_tokens,
      own_output_tokens = tenant_spend_monthly.own_output_tokens + EXCLUDED.own_output_tokens
    RETURNING cost_micros`;
  // Alerts are about the platform's budget: a call on the tenant's own key cannot cross it.
  if (p.costMicros === 0) return;
  await checkThresholds(tenantId, month, Number(rows[0]?.cost_micros ?? 0));
}

async function checkThresholds(tenantId: string, month: Date, spent: number) {
  const budget = await prisma.tenantBudget.findUnique({ where: { tenantId }, include: { tenant: { select: { name: true } } } });
  if (!budget) return;
  const limit = Number(budget.monthlyMicros);
  const full = spent >= limit;
  if (!full && spent < (limit * budget.alertPct) / 100) return;

  // Flip the flag with a conditional update: only the call that actually changes it sends the email.
  const flipped = full
    ? await prisma.$queryRaw<{ n: number }[]>`UPDATE tenant_spend_monthly SET alerted_full = true, alerted_warn = true WHERE tenant_id = ${tenantId}::uuid AND month = ${month}::date AND alerted_full = false RETURNING 1 AS n`
    : await prisma.$queryRaw<{ n: number }[]>`UPDATE tenant_spend_monthly SET alerted_warn = true WHERE tenant_id = ${tenantId}::uuid AND month = ${month}::date AND alerted_warn = false RETURNING 1 AS n`;
  if (flipped.length === 0) return;

  void sendBudgetAlert({ kind: full ? 'full' : 'warn', tenantId, tenantName: budget.tenant.name, spentMicros: spent, limitMicros: limit, pct: (spent / limit) * 100 });
}
