import { withTenant } from '../db/tenantContext';
import { getTenant } from '../tenants/tenant.service';
import { getBudgetStatus, type BudgetStatus } from './budget';
import { friendlyModelName, modelsInUse, type ModelInUse } from './models';
import { isoDay, monthStart } from './period';

export type RangeKey = '14d' | '30d' | 'month';
export const RANGE_KEYS: readonly RangeKey[] = ['14d', '30d', 'month'];

const DAY_MS = 86_400_000;
const utcToday = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

export interface DailyRow {
  day: string;
  messages: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number | null;
  /** The part of the numbers above that ran on the tenant's own Anthropic key (billed to them by Anthropic, so always visible to them). */
  ownInputTokens: number;
  ownOutputTokens: number;
  ownCostMicros: number;
}
export interface Totals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number | null;
}
export interface UsageReport {
  range: { key: RangeKey; from: string; to: string; days: number };
  /** Real customer traffic only. Playground chats are counted separately below. */
  customer: Totals & { messages: number; conversations: number };
  playground: Totals;
  daily: DailyRow[];
  /** All model usage in the period, Playground testing included (it is real spend, and it is how a new workspace first sees its models). */
  byPurpose: (Totals & { purpose: string; kind: string })[];
  byModel: (Totals & { model: string; name: string })[];
  /** Whose key paid, over the whole period (Playground included). Own-key costs are estimates at list prices. */
  bySource: { platform: Totals; own: Totals };
  budget: Omit<BudgetStatus, 'monthlyMicros' | 'spentMicros'> & { monthlyMicros: number | null; spentMicros: number | null };
  models: ModelInUse[];
  /** True when some of the cost is an estimate (embeddings, or a model without a published price). */
  hasEstimates: boolean;
  /** False for roles that may not see money: every cost above is null and the budget shows percentages only. */
  showsCost: boolean;
}

const n = (v: unknown) => Number(v ?? 0);

export async function usageReport(tenantId: string, key: RangeKey, now: Date = new Date()): Promise<UsageReport> {
  await getTenant(tenantId);
  const today = utcToday(now);
  const from = key === 'month' ? monthStart(now) : new Date(today.getTime() - ((key === '14d' ? 14 : 30) - 1) * DAY_MS);
  const days = Math.round((today.getTime() - from.getTime()) / DAY_MS) + 1;
  const fromDay = isoDay(from);

  const [messages, conversations, ledgerDaily, byPurpose, byModel, playground, estimated, bySource, budget] = await Promise.all([
    withTenant(tenantId, (tx) =>
      tx.$queryRaw<{ day: Date; count: bigint }[]>`
        SELECT m.created_at::date AS day, count(*) AS count
        FROM messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE m.role = 'user' AND m.created_at >= ${fromDay}::date AND c.external_user_id IS DISTINCT FROM 'admin-debug'
        GROUP BY 1`,
    ),
    withTenant(tenantId, (tx) =>
      tx.$queryRaw<{ count: bigint }[]>`
        SELECT count(DISTINCT m.conversation_id) AS count
        FROM messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE m.role = 'user' AND m.created_at >= ${fromDay}::date AND c.external_user_id IS DISTINCT FROM 'admin-debug'`,
    ),
    withTenant(tenantId, (tx) =>
      tx.$queryRaw<{ day: Date; input: bigint; output: bigint; cost: bigint; own_input: bigint; own_output: bigint; own_cost: bigint }[]>`
        SELECT created_at::date AS day, sum(input_tokens) AS input, sum(output_tokens) AS output, sum(cost_micros) AS cost,
          coalesce(sum(input_tokens) FILTER (WHERE key_source = 'own'), 0) AS own_input,
          coalesce(sum(output_tokens) FILTER (WHERE key_source = 'own'), 0) AS own_output,
          coalesce(sum(cost_micros) FILTER (WHERE key_source = 'own'), 0) AS own_cost
        FROM llm_usage WHERE is_test = false AND created_at >= ${fromDay}::date GROUP BY 1`,
    ),
    withTenant(tenantId, (tx) =>
      tx.$queryRaw<{ purpose: string; kind: string; calls: bigint; input: bigint; output: bigint; cost: bigint }[]>`
        SELECT purpose, kind, count(*) AS calls, sum(input_tokens) AS input, sum(output_tokens) AS output, sum(cost_micros) AS cost
        FROM llm_usage WHERE created_at >= ${fromDay}::date GROUP BY 1, 2 ORDER BY cost DESC`,
    ),
    withTenant(tenantId, (tx) =>
      tx.$queryRaw<{ model: string; calls: bigint; input: bigint; output: bigint; cost: bigint }[]>`
        SELECT model, count(*) AS calls, sum(input_tokens) AS input, sum(output_tokens) AS output, sum(cost_micros) AS cost
        FROM llm_usage WHERE created_at >= ${fromDay}::date GROUP BY 1 ORDER BY cost DESC`,
    ),
    withTenant(tenantId, (tx) =>
      tx.$queryRaw<{ calls: bigint; input: bigint; output: bigint; cost: bigint }[]>`
        SELECT count(*) AS calls, coalesce(sum(input_tokens), 0) AS input, coalesce(sum(output_tokens), 0) AS output, coalesce(sum(cost_micros), 0) AS cost
        FROM llm_usage WHERE is_test = true AND created_at >= ${fromDay}::date`,
    ),
    withTenant(tenantId, (tx) =>
      tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM llm_usage WHERE estimated = true AND created_at >= ${fromDay}::date`,
    ),
    withTenant(tenantId, (tx) =>
      tx.$queryRaw<{ source: string; calls: bigint; input: bigint; output: bigint; cost: bigint }[]>`
        SELECT key_source AS source, count(*) AS calls, coalesce(sum(input_tokens), 0) AS input, coalesce(sum(output_tokens), 0) AS output, coalesce(sum(cost_micros), 0) AS cost
        FROM llm_usage WHERE created_at >= ${fromDay}::date GROUP BY 1`,
    ),
    getBudgetStatus(tenantId, now),
  ]);

  const msgByDay = new Map(messages.map((r) => [isoDay(r.day), n(r.count)]));
  const usageByDay = new Map(ledgerDaily.map((r) => [isoDay(r.day), r]));
  const daily: DailyRow[] = Array.from({ length: days }, (_, i) => {
    const day = isoDay(new Date(from.getTime() + i * DAY_MS));
    const u = usageByDay.get(day);
    return {
      day,
      messages: msgByDay.get(day) ?? 0,
      inputTokens: n(u?.input),
      outputTokens: n(u?.output),
      costMicros: n(u?.cost),
      ownInputTokens: n(u?.own_input),
      ownOutputTokens: n(u?.own_output),
      ownCostMicros: n(u?.own_cost),
    };
  });

  const sum = (f: (d: DailyRow) => number) => daily.reduce((t, d) => t + f(d), 0);
  const pg = playground[0];
  const source = (s: string): Totals => {
    const r = bySource.find((x) => x.source === s);
    return { calls: n(r?.calls), inputTokens: n(r?.input), outputTokens: n(r?.output), costMicros: n(r?.cost) };
  };
  return {
    range: { key, from: fromDay, to: isoDay(today), days },
    customer: {
      messages: sum((d) => d.messages),
      conversations: n(conversations[0]?.count),
      // The breakdown includes Playground calls, so take those out to get the customer count.
      calls: byModel.reduce((t, r) => t + n(r.calls), 0) - n(pg?.calls),
      inputTokens: sum((d) => d.inputTokens),
      outputTokens: sum((d) => d.outputTokens),
      costMicros: sum((d) => d.costMicros ?? 0),
    },
    playground: { calls: n(pg?.calls), inputTokens: n(pg?.input), outputTokens: n(pg?.output), costMicros: n(pg?.cost) },
    daily,
    byPurpose: byPurpose.map((r) => ({ purpose: r.purpose, kind: r.kind, calls: n(r.calls), inputTokens: n(r.input), outputTokens: n(r.output), costMicros: n(r.cost) })),
    byModel: byModel.map((r) => ({ model: r.model, name: friendlyModelName(r.model), calls: n(r.calls), inputTokens: n(r.input), outputTokens: n(r.output), costMicros: n(r.cost) })),
    bySource: { platform: source('platform'), own: source('own') },
    budget,
    models: modelsInUse(),
    hasEstimates: n(estimated[0]?.n) > 0,
    showsCost: true,
  };
}

/**
 * The report as a tenant's own team sees it: tokens, messages and "how much of the allowance is used", but no
 * dollar amount anywhere, so what we pay for the models and what each tenant's budget is stay private.
 */
export function withoutMoney(r: UsageReport): UsageReport {
  return {
    ...r,
    showsCost: false,
    customer: { ...r.customer, costMicros: null },
    playground: { ...r.playground, costMicros: null },
    daily: r.daily.map((d) => ({ ...d, costMicros: null })),
    byPurpose: r.byPurpose.map((p) => ({ ...p, costMicros: null })),
    byModel: r.byModel.map((m) => ({ ...m, costMicros: null })),
    // What runs on the tenant's own key is their own bill, so that cost stays visible; the platform's price stays private.
    bySource: { platform: { ...r.bySource.platform, costMicros: null }, own: r.bySource.own },
    budget: { ...r.budget, monthlyMicros: null, spentMicros: null },
  };
}

export interface ConversationUsage {
  inputTokens: number;
  outputTokens: number;
  costMicros: number | null;
}

/** Tokens and cost per conversation, for the conversation list and thread header. */
export async function conversationUsage(tenantId: string, ids: string[]): Promise<Map<string, ConversationUsage>> {
  if (ids.length === 0) return new Map();
  const rows = await withTenant(tenantId, (tx) =>
    tx.llmUsage.groupBy({
      by: ['conversationId'],
      where: { conversationId: { in: ids } },
      _sum: { inputTokens: true, outputTokens: true, costMicros: true },
    }),
  );
  return new Map(rows.filter((r) => r.conversationId).map((r) => [r.conversationId as string, { inputTokens: r._sum.inputTokens ?? 0, outputTokens: r._sum.outputTokens ?? 0, costMicros: r._sum.costMicros ?? 0 }]));
}

export function withoutConversationMoney<T extends { usage: ConversationUsage | null }>(row: T): T {
  return row.usage ? { ...row, usage: { ...row.usage, costMicros: null } } : row;
}
