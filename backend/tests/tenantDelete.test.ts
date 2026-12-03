import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app';
import { chatTurn } from '../src/chat/conversation';
import { prisma } from '../src/db/prisma';
import { withTenant } from '../src/db/tenantContext';
import * as ingest from '../src/ingest/ingest.service';
import { consumeDailyMessage, createApiKey, createTenant, deleteTenant, getTenant, resolveApiKey, saveWidgetConfig, updateConfig } from '../src/tenants/tenant.service';
import { cleanupMadeUsers, makeUser } from './helpers/auth';
import { classification, FakeLlm } from './helpers/fakeLlm';

const suffix = Date.now().toString(36);
const cfg = {
  tone: 'friendly',
  instructions: '',
  language: 'en',
  alwaysEscalate: [],
  escalationEmails: ['support@client.test'],
  coverageThreshold: 0.1,
  confidenceThreshold: 0.7,
  fallbackMessage: 'fallback',
};
const KB = '# Handbook\n\n## Refunds\n\nCustomers may request a refund within thirty days of purchase. Refunds are returned to the original payment method.\n';

let server: Server;
let base: string;
const created: string[] = [];

/** Builds a tenant that owns a row in every table, so the delete has something to remove from each one. */
async function populate(slug: string) {
  const { tenant } = await createTenant({ name: `Del ${slug}`, slug, config: cfg });
  created.push(tenant.id);
  const id = tenant.id;
  await updateConfig(id, { ...cfg, tone: 'second version' });
  await saveWidgetConfig(id, { title: 'Hi', subtitle: '', greeting: 'Hello', placeholder: 'Ask', primaryColor: '#0b7a68', position: 'right', theme: 'auto', suggestedQuestions: [], showBranding: true });
  const key = await createApiKey(id, { name: 'server', kind: 'secret', allowedOrigins: [] });
  await consumeDailyMessage((await prisma.apiKey.findFirstOrThrow({ where: { tenantId: id } })).id, 100); // api_key_usage
  const [job] = await ingest.enqueueIngestion(id, [{ filename: 'handbook.md', buffer: Buffer.from(KB) }]);
  for (let i = 0; i < 100; i++) {
    const j = await ingest.getJob(id, job!.id);
    if (!['queued', 'processing'].includes(j.status)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  // An escalated conversation: messages, a held-back draft and a queued hand-off email.
  await chatTurn(id, { message: 'human please', userId: 'v1' }, { llm: new FakeLlm({ classify: () => classification({ intent: 'needs_human' }) }) });
  await withTenant(id, (tx) => tx.kbGap.create({ data: { tenantId: id, query: 'something we cannot answer' } }));
  return { id, apiKey: key.apiKey };
}

/** Every table that has a tenant_id column, read from the live schema so a table added later is covered automatically. */
async function tenantTables(): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.columns WHERE column_name = 'tenant_id' AND table_schema = 'public' ORDER BY table_name`;
  return rows.map((r) => r.table_name);
}

async function rowCounts(tenantId: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of await tenantTables()) {
    // Table names come from information_schema, never from input. withTenant sets the context row-level security needs.
    const [row] = await withTenant(tenantId, (tx) => tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${table}" WHERE tenant_id = $1::uuid`, tenantId));
    out[table] = row!.n;
  }
  out.api_key_usage = await prisma.apiKeyUsage.count({ where: { apiKey: { tenantId } } });
  return out;
}

beforeAll(() => {
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: created } } });
  await cleanupMadeUsers();
  await prisma.$disconnect();
  server.close();
});

describe('deleting a tenant', () => {
  it('removes every row in every table it owns, and leaves other tenants alone', async () => {
    const doomed = await populate(`del-a-${suffix}`);
    const other = await populate(`del-b-${suffix}`);

    const before = await rowCounts(doomed.id);
    const otherBefore = await rowCounts(other.id);
    // The test is only meaningful if each of these tables really held data first.
    for (const table of ['tenant_configs', 'widget_configs', 'api_keys', 'api_key_usage', 'kb_documents', 'kb_chunks', 'ingestion_jobs', 'conversations', 'messages', 'notification_outbox', 'kb_gaps']) {
      expect(before[table], `${table} should have had rows before deleting`).toBeGreaterThan(0);
    }

    await deleteTenant(doomed.id, `del-a-${suffix}`);

    const after = await rowCounts(doomed.id);
    expect(Object.entries(after).filter(([, n]) => n !== 0)).toEqual([]); // nothing left in any table
    await expect(getTenant(doomed.id)).rejects.toMatchObject({ status: 404 });
    expect(await resolveApiKey(doomed.apiKey)).toBeNull(); // the website widget stops working immediately

    expect(await rowCounts(other.id)).toEqual(otherBefore); // the other client is untouched
    expect(await resolveApiKey(other.apiKey)).not.toBeNull();
  });

  it('refuses without the right slug and deletes nothing', async () => {
    const t = await populate(`del-c-${suffix}`);
    const before = await rowCounts(t.id);
    await expect(deleteTenant(t.id, 'wrong-slug')).rejects.toMatchObject({ status: 400 });
    await expect(deleteTenant(t.id, '')).rejects.toMatchObject({ status: 400 });
    expect(await rowCounts(t.id)).toEqual(before);
  });

  it('404s for a tenant that does not exist', async () => {
    await expect(deleteTenant('00000000-0000-4000-8000-000000000000', 'x')).rejects.toMatchObject({ status: 404 });
  });

  it('over HTTP: needs the admin key and the slug in the body, then answers 204', async () => {
    const t = await populate(`del-d-${suffix}`);
    const call = (headers: Record<string, string>, body?: unknown) =>
      fetch(`${base}/admin/tenants/${t.id}`, { method: 'DELETE', headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const boss = await makeUser('super_admin', null);
    const admin = { authorization: `Bearer ${boss.token}` };

    expect((await call({}, { confirm: `del-d-${suffix}` })).status).toBe(401);
    // A tenant's own admin may not delete the tenant, even their own.
    const own = await makeUser('tenant_admin', t.id);
    expect((await call({ authorization: `Bearer ${own.token}` }, { confirm: `del-d-${suffix}` })).status).toBe(403);
    expect((await call(admin)).status).toBe(400); // no confirmation at all
    expect((await call(admin, { confirm: 'nope' })).status).toBe(400);
    expect((await getTenant(t.id)).id).toBe(t.id); // still there

    expect((await call(admin, { confirm: `del-d-${suffix}` })).status).toBe(204);
    expect((await call(admin, { confirm: `del-d-${suffix}` })).status).toBe(404); // already gone
    expect(Object.values(await rowCounts(t.id)).every((n) => n === 0)).toBe(true);
  });
});
