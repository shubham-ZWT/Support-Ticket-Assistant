import { prisma } from '../db/prisma';
import { badRequest, notFound } from '../lib/errors';
import { monthStart, nextMonthStart } from './period';
import { microsToUsd, usdToMicros } from './pricing';

export type BudgetState = 'none' | 'ok' | 'warning' | 'exhausted';

export interface BudgetStatus {
  /** Null = no limit set. */
  monthlyMicros: number | null;
  alertPct: number;
  spentMicros: number;
  /** Share of the limit used, 0 to 100+ (null when there is no limit). */
  pct: number | null;
  state: BudgetState;
  periodStart: Date;
  resetsAt: Date;
}

const stateOf = (spent: number, limit: number | null, alertPct: number): BudgetState => {
  if (limit === null) return 'none';
  if (spent >= limit) return 'exhausted';
  return spent >= (limit * alertPct) / 100 ? 'warning' : 'ok';
};

export async function getBudgetStatus(tenantId: string, now: Date = new Date()): Promise<BudgetStatus> {
  const month = monthStart(now);
  const [budget, spend] = await Promise.all([
    prisma.tenantBudget.findUnique({ where: { tenantId } }),
    prisma.tenantSpendMonthly.findUnique({ where: { tenantId_month: { tenantId, month } } }),
  ]);
  const limit = budget ? Number(budget.monthlyMicros) : null;
  const alertPct = budget?.alertPct ?? 80;
  const spent = spend ? Number(spend.costMicros) : 0;
  return {
    monthlyMicros: limit,
    alertPct,
    spentMicros: spent,
    pct: limit ? (spent / limit) * 100 : null,
    state: stateOf(spent, limit, alertPct),
    periodStart: month,
    resetsAt: nextMonthStart(now),
  };
}

/** The check the pipeline makes before every paid run: one small read per message. */
export async function isBudgetExhausted(tenantId: string): Promise<boolean> {
  return (await getBudgetStatus(tenantId)).state === 'exhausted';
}

/** Sets (or, with `null`, removes) a tenant's monthly limit. Only the platform operator may call this (enforced at the route). */
export async function setBudget(tenantId: string, input: { monthlyUsd: number | null; alertPct?: number }) {
  if (!(await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true } }))) throw notFound('Tenant not found');
  if (input.monthlyUsd === null) {
    await prisma.tenantBudget.deleteMany({ where: { tenantId } });
  } else {
    if (!(input.monthlyUsd > 0) || input.monthlyUsd > 1_000_000) throw badRequest('The monthly budget must be more than $0 and at most $1,000,000.');
    const monthlyMicros = BigInt(usdToMicros(input.monthlyUsd));
    const alertPct = input.alertPct ?? 80;
    await prisma.tenantBudget.upsert({
      where: { tenantId },
      create: { tenantId, monthlyMicros, alertPct },
      update: { monthlyMicros, alertPct },
    });
  }
  // A changed limit starts a fresh round of alerts for this month.
  await prisma.tenantSpendMonthly.updateMany({ where: { tenantId, month: monthStart() }, data: { alertedWarn: false, alertedFull: false } });
  return getBudgetStatus(tenantId);
}

/** Every tenant's spend this month against its limit, biggest spenders first. Operator view. */
export async function spendOverview(now: Date = new Date()) {
  const month = monthStart(now);
  const tenants = await prisma.tenant.findMany({
    select: { id: true, name: true, slug: true, status: true, budget: true, spend: { where: { month } } },
  });
  return tenants
    .map((t) => {
      const spent = t.spend[0] ? Number(t.spend[0].costMicros) : 0;
      const limit = t.budget ? Number(t.budget.monthlyMicros) : null;
      const alertPct = t.budget?.alertPct ?? 80;
      return {
        tenantId: t.id,
        name: t.name,
        slug: t.slug,
        status: t.status,
        spentUsd: microsToUsd(spent),
        testSpentUsd: microsToUsd(t.spend[0] ? Number(t.spend[0].testCostMicros) : 0),
        inputTokens: t.spend[0] ? Number(t.spend[0].inputTokens) : 0,
        outputTokens: t.spend[0] ? Number(t.spend[0].outputTokens) : 0,
        /** Usage on the tenant's own key: not our cost, shown so the operator can see who is paying. */
        ownSpentUsd: microsToUsd(t.spend[0] ? Number(t.spend[0].ownCostMicros) : 0),
        ownInputTokens: t.spend[0] ? Number(t.spend[0].ownInputTokens) : 0,
        ownOutputTokens: t.spend[0] ? Number(t.spend[0].ownOutputTokens) : 0,
        budgetUsd: limit === null ? null : microsToUsd(limit),
        alertPct,
        pct: limit ? (spent / limit) * 100 : null,
        state: stateOf(spent, limit, alertPct),
      };
    })
    .sort((a, b) => b.spentUsd - a.spentUsd);
}
