import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app';
import { chatTurn, listConversations, TEST_USER_ID } from '../src/chat/conversation';
import { env } from '../src/config/env';
import { prisma } from '../src/db/prisma';
import { withTenant } from '../src/db/tenantContext';
import * as ingest from '../src/ingest/ingest.service';
import { setMailer, type MailMessage } from '../src/notify/mailer';
import { createTenant } from '../src/tenants/tenant.service';
import { setBudget, getBudgetStatus } from '../src/usage/budget';
import { friendlyModelName } from '../src/usage/models';
import { baseModelId, embeddingCost, llmCost } from '../src/usage/pricing';
import { cleanupMadeUsers, makeUser } from './helpers/auth';
import { classification, FakeLlm, generation, supported, type FakeScript } from './helpers/fakeLlm';

const suffix = Date.now().toString(36);
const cfg = {
  tone: 'friendly',
  instructions: '',
  language: 'en',
  alwaysEscalate: [],
  escalationEmails: ['team@usage.test'],
  coverageThreshold: 0.1,
  confidenceThreshold: 0.7,
  fallbackMessage: 'I am passing you to our team.',
};
const KB = `# Support Handbook

## Refunds

Customers may request a refund within thirty days of purchase. Refunds are returned to the original payment method within five business days after approval.
`;
const Q = 'How do I get a refund within thirty days of purchase?';

const grounded = (req: { messages: { content: string }[] }) => {
  const m = req.messages.at(-1)!.content.match(/<source id="S1"[^\n]*\n([\s\S]*?)\n<\/source>/);
  const quote = m![1]!.split(/\s+/).slice(0, 12).join(' ');
  return generation({ answer: 'Here is what our help documentation says.', citations: [{ source: 'S1', quote }] });
};
const script = (over: FakeScript = {}): FakeScript => ({ classify: () => classification(), generate: (r) => grounded(r), ground: () => supported, rewrite: () => ({ standalone_query: Q }), summarize: () => ({ summary: 's' }), ...over });

let server: Server;
let base: string;
let tenantId: string;
let otherTenantId: string;
const sent: MailMessage[] = [];
const json = { 'content-type': 'application/json' };
const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
  fetch(base + path, { method, headers: { ...(body === undefined ? {} : json), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });

/** One fake-model turn costs: classify + ground on the checks model, generate on the answer model, at 100 in / 50 out each. */
const TURN_LLM_MICROS = llmCost(env.CLASSIFIER_MODEL, 100, 50).micros * 2 + llmCost(env.GENERATION_MODEL, 100, 50).micros;

/** The ledger is tenant-scoped (row-level security), so it is read the way the app reads it: inside the tenant's context. */
const ledger = (tid: string, where: Record<string, unknown> = {}) => withTenant(tid, (tx) => tx.llmUsage.findMany({ where: where as never }));

async function waitFor(cond: () => boolean) {
  for (let i = 0; i < 40 && !cond(); i++) await new Promise((r) => setTimeout(r, 50));
}

beforeAll(async () => {
  setMailer({ send: async (m) => void sent.push(m) });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  tenantId = (await createTenant({ name: 'Usage Co', slug: `usage-${suffix}`, config: cfg })).tenant.id;
  otherTenantId = (await createTenant({ name: 'Other Usage', slug: `usage-o-${suffix}`, config: cfg })).tenant.id;
  const [job] = await ingest.enqueueIngestion(tenantId, [{ filename: 'handbook.md', buffer: Buffer.from(KB) }]);
  for (let i = 0; i < 100; i++) {
    const j = await ingest.getJob(tenantId, job!.id);
    if (!['queued', 'processing'].includes(j.status)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
});

afterAll(async () => {
  setMailer(null);
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, otherTenantId] } } });
  await cleanupMadeUsers();
  await prisma.$disconnect();
  server.close();
});

describe('pricing', () => {
  it('prices a call in micro-dollars from the published per-million-token rates', () => {
    expect(llmCost('claude-sonnet-5-5', 1_000_000, 1_000_000).micros).toBe(12_000_000); // $2 in + $10 out
    expect(llmCost('claude-haiku-5-5', 100, 50).micros).toBe(35); // 100 x 0.10 + 50 x 0.50
    expect(llmCost('claude-haiku-5-5', 200_000, 1000).micros).toBe(Math.round(200_000 * 0.5 + 1000 * 2.5)); // long-prompt rate
    expect(llmCost('claude-haiku-5-5-20261001', 100, 50).micros).toBe(35); // a dated id is the same model
    expect(llmCost('claude-sonnet-5-5', 0, 0).micros).toBe(0);
  });

  it('flags a model it has no price for and charges the fallback rate instead of zero', () => {
    const c = llmCost('claude-unknown-9', 1000, 1000, 'claude-sonnet-5-5');
    expect(c.known).toBe(false);
    expect(c.micros).toBe(12_000);
    expect(llmCost('claude-sonnet-5-5', 1, 1).known).toBe(true);
  });

  it('prices embeddings per million tokens, and offline embeddings as free', () => {
    expect(embeddingCost('voyage-3.5', 1_000_000).micros).toBe(60_000);
    expect(embeddingCost('local-hash', 5_000_000).micros).toBe(0);
  });

  it('names models for people', () => {
    expect(friendlyModelName('claude-sonnet-5-5')).toBe('Claude Sonnet 5.5');
    expect(friendlyModelName('claude-haiku-5-5')).toBe('Claude Haiku 5.5');
    expect(friendlyModelName('claude-opus-5')).toBe('Claude Opus 5');
    expect(baseModelId('claude-opus-5-5-20261001')).toBe('claude-opus-5-5');
  });
});

describe('recording', () => {
  it('writes one row per call with the model it ran on, and adds up the month', async () => {
    const before = await getBudgetStatus(tenantId);
    const llm = new FakeLlm(script());
    const turn = await chatTurn(tenantId, { message: Q, userId: 'customer-1' }, { llm });
    expect(turn.action).toBe('answer');

    const rows = await ledger(tenantId, { conversationId: turn.conversationId! });
    const llmRows = rows.filter((r) => r.kind === 'llm');
    expect(llmRows.map((r) => r.purpose).sort()).toEqual(['classify', 'generate', 'ground']);
    expect(llmRows.find((r) => r.purpose === 'generate')).toMatchObject({ model: env.GENERATION_MODEL, inputTokens: 100, outputTokens: 50, isTest: false });
    expect(llmRows.find((r) => r.purpose === 'classify')?.model).toBe(env.CLASSIFIER_MODEL);
    expect(llmRows.reduce((n, r) => n + r.costMicros, 0)).toBe(TURN_LLM_MICROS);
    // The question was embedded: an estimate, tied to the same conversation.
    expect(rows.find((r) => r.kind === 'embedding')).toMatchObject({ purpose: 'query', estimated: true });
    expect(rows.every((r) => r.messageId === turn.messageId)).toBe(true);

    const after = await getBudgetStatus(tenantId);
    expect(after.spentMicros - before.spentMicros).toBe(rows.reduce((n, r) => n + r.costMicros, 0));
  });

  it('counts document indexing, marks Playground chats as tests, and keeps tenants apart', async () => {
    expect((await ledger(tenantId, { purpose: 'ingest', kind: 'embedding' })).length).toBeGreaterThan(0);
    const playground = await chatTurn(tenantId, { message: Q, userId: TEST_USER_ID }, { llm: new FakeLlm(script()) });
    const rows = await ledger(tenantId, { conversationId: playground.conversationId! });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.isTest)).toBe(true);
    const spend = await prisma.tenantSpendMonthly.findFirstOrThrow({ where: { tenantId } });
    expect(Number(spend.testCostMicros)).toBeGreaterThanOrEqual(TURN_LLM_MICROS);
    expect(await ledger(otherTenantId)).toHaveLength(0);
  });

  it('records what was spent even when the turn ends in an escalation', async () => {
    const llm = new FakeLlm(script({ classify: () => classification({ intent: 'needs_human' }) }));
    const t = await chatTurn(tenantId, { message: 'I want a human please', userId: 'customer-2' }, { llm });
    expect(t.action).toBe('escalate');
    const rows = await ledger(tenantId, { conversationId: t.conversationId!, kind: 'llm' });
    expect(rows.map((r) => r.purpose)).toContain('classify');
  });

  it('shows tokens and cost per conversation', async () => {
    const t = await chatTurn(tenantId, { message: Q, userId: 'customer-3' }, { llm: new FakeLlm(script()) });
    const row = (await listConversations(tenantId)).find((c) => c.id === t.conversationId)!;
    expect(row.usage!.inputTokens).toBeGreaterThanOrEqual(300); // three model calls, plus the question's embedding estimate
    expect(row.usage!.outputTokens).toBe(150);
    expect(row.usage!.costMicros).toBeGreaterThanOrEqual(TURN_LLM_MICROS);
  });
});

describe('the usage report', () => {
  it('separates customer traffic from the Playground, and hides money from a tenant admin', async () => {
    const boss = await makeUser('super_admin', null);
    const owner = await makeUser('tenant_admin', tenantId);
    const agent = await makeUser('agent', tenantId);

    const r = await (await call('GET', `/admin/tenants/${tenantId}/usage?range=30d`, boss.headers)).json();
    expect(r.range).toMatchObject({ key: '30d', days: 30 });
    expect(r.daily).toHaveLength(30);
    expect(r.customer.messages).toBeGreaterThanOrEqual(3); // customer-1..3 and the escalated one; the Playground is excluded
    expect(r.playground.calls).toBeGreaterThan(0);
    expect(r.customer.costMicros).toBeGreaterThan(0);
    expect(r.byModel.map((m: { model: string }) => m.model)).toContain(env.GENERATION_MODEL);
    expect(r.byPurpose.map((p: { purpose: string }) => p.purpose)).toEqual(expect.arrayContaining(['generate', 'classify', 'ground', 'query', 'ingest']));
    expect(r.models.map((m: { role: string }) => m.role)).toEqual(['answers', 'checks', 'search']);
    expect(r.showsCost).toBe(true);

    const t = await (await call('GET', `/admin/tenants/${tenantId}/usage`, owner.headers)).json();
    expect(t.showsCost).toBe(false);
    expect(t.customer.inputTokens).toBeGreaterThan(0); // tokens are visible
    expect(t.customer.costMicros).toBeNull();
    expect(t.playground.costMicros).toBeNull();
    expect(t.byModel.every((m: { costMicros: unknown }) => m.costMicros === null)).toBe(true);
    expect(t.daily.every((d: { costMicros: unknown }) => d.costMicros === null)).toBe(true);
    expect(t.budget.monthlyMicros).toBeNull();
    expect(t.budget.spentMicros).toBeNull();

    expect((await call('GET', `/admin/tenants/${tenantId}/usage`, agent.headers)).status).toBe(403);
    expect((await call('GET', `/admin/tenants/${otherTenantId}/usage`, owner.headers)).status).toBe(404);
    expect((await call('GET', `/admin/tenants/${tenantId}/usage?range=1y`, boss.headers)).status).toBe(400);
  });

  it('lists the models and what they were used for even when a workspace has only been tested in the Playground', async () => {
    const boss = await makeUser('super_admin', null);
    const t = (await createTenant({ name: 'Playground Only', slug: `usage-pg-${suffix}`, config: cfg })).tenant.id;
    try {
      await chatTurn(t, { message: Q, userId: TEST_USER_ID }, { llm: new FakeLlm(script({ classify: () => classification({ intent: 'needs_human' }) })) });
      const r = await (await call('GET', `/admin/tenants/${t}/usage`, boss.headers)).json();
      expect(r.customer).toMatchObject({ messages: 0, conversations: 0, calls: 0 }); // no customer traffic...
      expect(r.playground.calls).toBeGreaterThan(0); // ...only testing
      expect(r.byModel.map((m: { model: string }) => m.model)).toContain(env.CLASSIFIER_MODEL); // but the models are still listed
      expect(r.byPurpose.map((p: { purpose: string }) => p.purpose)).toContain('classify');
      expect(r.byModel.reduce((n: number, m: { calls: number }) => n + m.calls, 0)).toBe(r.playground.calls); // and add up to what was spent
    } finally {
      await prisma.tenant.delete({ where: { id: t } });
    }
  });

  it('strips cost from conversation lists for tenant admins and hides usage from agents', async () => {
    const boss = await makeUser('super_admin', null);
    const owner = await makeUser('tenant_admin', tenantId);
    const agent = await makeUser('agent', tenantId);
    const asBoss = await (await call('GET', `/admin/tenants/${tenantId}/conversations`, boss.headers)).json();
    const asOwner = await (await call('GET', `/admin/tenants/${tenantId}/conversations`, owner.headers)).json();
    const asAgent = await (await call('GET', `/admin/tenants/${tenantId}/conversations`, agent.headers)).json();
    expect(asBoss.find((c: { usage: unknown }) => c.usage).usage.costMicros).toBeGreaterThan(0);
    expect(asOwner.find((c: { usage: unknown }) => c.usage).usage.costMicros).toBeNull();
    expect(asOwner.find((c: { usage: unknown }) => c.usage).usage.inputTokens).toBeGreaterThan(0);
    expect(asAgent.every((c: { usage: unknown }) => c.usage === null)).toBe(true);
  });

  it('lists the models in use and the spend of every tenant for the operator only', async () => {
    const boss = await makeUser('super_admin', null);
    const owner = await makeUser('tenant_admin', tenantId);
    const models = await (await call('GET', `/admin/tenants/${tenantId}/models`, owner.headers)).json();
    expect(models[0]).toMatchObject({ role: 'answers', id: env.GENERATION_MODEL, name: friendlyModelName(env.GENERATION_MODEL) });
    expect(JSON.stringify(models)).not.toMatch(/price|\$/i); // no rates leak to the tenant

    const overview = await (await call('GET', '/admin/usage-overview', boss.headers)).json();
    expect(overview.find((t: { tenantId: string }) => t.tenantId === tenantId).spentUsd).toBeGreaterThan(0);
    expect((await call('GET', '/admin/usage-overview', owner.headers)).status).toBe(403);
  });
});

describe('budgets', () => {
  it('only the platform operator sets a budget, and bad values are refused', async () => {
    const boss = await makeUser('super_admin', null);
    const owner = await makeUser('tenant_admin', tenantId);
    expect((await call('PUT', `/admin/tenants/${tenantId}/budget`, owner.headers, { monthlyUsd: 50 })).status).toBe(403);
    expect((await call('PUT', `/admin/tenants/${tenantId}/budget`, boss.headers, { monthlyUsd: 0 })).status).toBe(400);
    expect((await call('PUT', `/admin/tenants/${tenantId}/budget`, boss.headers, { monthlyUsd: -5 })).status).toBe(400);
    expect((await call('PUT', `/admin/tenants/${tenantId}/budget`, boss.headers, { monthlyUsd: 10, alertPct: 150 })).status).toBe(400);
    const ok = await call('PUT', `/admin/tenants/${tenantId}/budget`, boss.headers, { monthlyUsd: 10, alertPct: 70 });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ monthlyMicros: 10_000_000, alertPct: 70, state: 'ok' });
    // A tenant admin sees the share used, never the amount.
    const view = await (await call('GET', `/admin/tenants/${tenantId}/usage`, owner.headers)).json();
    expect(view.budget).toMatchObject({ monthlyMicros: null, state: 'ok', alertPct: 70 });
    expect(view.budget.pct).toBeGreaterThanOrEqual(0);
    await setBudget(tenantId, { monthlyUsd: null });
    expect((await getBudgetStatus(tenantId)).state).toBe('none');
  });

  it('pauses the assistant when the budget is used up: no paid call, a person takes over, alerts go out once', async () => {
    const boss = await makeUser('super_admin', null);
    sent.length = 0;
    const spent = (await getBudgetStatus(tenantId)).spentMicros;
    // A limit just above what is already spent, so the next turn crosses it.
    await setBudget(tenantId, { monthlyUsd: (spent + 300) / 1_000_000, alertPct: 80 });
    expect((await getBudgetStatus(tenantId)).state).not.toBe('exhausted');

    const crossing = await chatTurn(tenantId, { message: Q, userId: 'customer-4' }, { llm: new FakeLlm(script()) });
    expect(crossing.action).toBe('answer'); // the turn that crosses the line still completes
    expect((await getBudgetStatus(tenantId)).state).toBe('exhausted');

    await waitFor(() => sent.length >= 2);
    const operatorMail = sent.find((m) => !m.to.includes('team@usage.test') && m.to.includes(boss.email));
    const tenantMail = sent.find((m) => m.to.includes('team@usage.test'));
    expect(operatorMail?.subject).toContain('budget reached');
    expect(operatorMail?.html).toContain('$'); // the operator sees real amounts
    expect(tenantMail?.html).not.toContain('$'); // the tenant never does
    expect(tenantMail?.text).not.toMatch(/\$\d/);
    expect(tenantMail?.subject).toContain('paused');
    const alertCount = sent.length;

    // The next customer: no model is called at all, the chat goes to a person with the tenant's own fallback message.
    const paused = new FakeLlm(script());
    const next = await chatTurn(tenantId, { message: Q, userId: 'customer-5' }, { llm: paused });
    expect(next.action).toBe('escalate');
    expect(next.escalation?.reason).toBe('budget_exhausted');
    expect(next.reply).toBe(cfg.fallbackMessage);
    expect(next.conversationStatus).toBe('escalated');
    expect(paused.calls).toHaveLength(0);
    expect(await ledger(tenantId, { conversationId: next.conversationId!, kind: 'llm' })).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 200));
    expect(sent.length).toBeGreaterThanOrEqual(alertCount); // and no second alert for the same crossing
    expect(sent.filter((m) => m.subject.includes('budget reached')).length).toBe(1);

    // Raising the limit lifts the pause immediately.
    await setBudget(tenantId, { monthlyUsd: 100 });
    const back = await chatTurn(tenantId, { message: Q, userId: 'customer-6' }, { llm: new FakeLlm(script()) });
    expect(back.action).toBe('answer');
    await setBudget(tenantId, { monthlyUsd: null });
  });

  it('warns at the alert threshold before the budget is reached', async () => {
    sent.length = 0;
    const spent = (await getBudgetStatus(tenantId)).spentMicros;
    // Limit chosen so one more turn lands between 80% and 100%.
    const limit = Math.ceil((spent + TURN_LLM_MICROS * 1.2) / 0.9);
    await setBudget(tenantId, { monthlyUsd: limit / 1_000_000, alertPct: 80 });
    await chatTurn(tenantId, { message: Q, userId: 'customer-7' }, { llm: new FakeLlm(script()) });
    await waitFor(() => sent.length >= 2);
    const state = (await getBudgetStatus(tenantId)).state;
    expect(state).toBe('warning');
    expect(sent.some((m) => m.subject.includes('AI budget at'))).toBe(true);
    expect(sent.some((m) => m.subject.includes('budget reached'))).toBe(false);
    await setBudget(tenantId, { monthlyUsd: null });
  });

  it('a budget on one tenant never affects another', async () => {
    await setBudget(tenantId, { monthlyUsd: 0.000001 });
    const t = await chatTurn(otherTenantId, { message: Q, userId: 'customer-8' }, { llm: new FakeLlm(script({ generate: () => generation({ answerable: false, answer: '', citations: [], confidence: 0.1 }) })) });
    expect(t.escalation?.reason).not.toBe('budget_exhausted');
    await setBudget(tenantId, { monthlyUsd: null });
  });
});
