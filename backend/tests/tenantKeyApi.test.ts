import Anthropic from '@anthropic-ai/sdk';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app';
import { prisma } from '../src/db/prisma';
import { __setClientFactory } from '../src/llm/tenantKey';
import { createTenant } from '../src/tenants/tenant.service';
import { cleanupMadeUsers, makeUser } from './helpers/auth';

const cfg = { tone: 'friendly', instructions: '', language: 'en', alwaysEscalate: [], coverageThreshold: 0.35, confidenceThreshold: 0.7, fallbackMessage: 'fallback' };
const KEY = 'sk-ant-api03-ROUTEKEYROUTEKEYROUTE-wxyz';

let server: Server;
let base: string;
let tenantId: string;
let otherTenantId: string;
let admin: Awaited<ReturnType<typeof makeUser>>;
let agent: Awaited<ReturnType<typeof makeUser>>;
let outsider: Awaited<ReturnType<typeof makeUser>>;

const call = (method: string, path: string, who: { headers: Record<string, string> }, body?: unknown) =>
  fetch(`${base}/admin/tenants/${tenantId}/llm-key${path}`, { method, headers: who.headers, body: body === undefined ? undefined : JSON.stringify(body) });

beforeAll(async () => {
  __setClientFactory(() => ({ messages: { create: async () => ({}) } }) as unknown as Pick<Anthropic, 'messages'>);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const suffix = Date.now().toString(36);
  tenantId = (await createTenant({ name: 'Key API Co', slug: `keyapi-${suffix}`, config: cfg })).tenant.id;
  otherTenantId = (await createTenant({ name: 'Other Co', slug: `keyapi-other-${suffix}`, config: cfg })).tenant.id;
  admin = await makeUser('tenant_admin', tenantId);
  agent = await makeUser('agent', tenantId);
  outsider = await makeUser('tenant_admin', otherTenantId);
});

afterAll(async () => {
  __setClientFactory(null);
  await cleanupMadeUsers();
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, otherTenantId] } } });
  await prisma.$disconnect();
  server.close();
});

describe('llm-key routes', () => {
  it('saves a key and never sends it back, in any response', async () => {
    const put = await call('PUT', '', admin, { apiKey: KEY });
    expect(put.status).toBe(200);
    const putText = await put.text();
    expect(putText).not.toContain(KEY);
    expect(JSON.parse(putText)).toMatchObject({ configured: true, masked: 'sk-ant-…wxyz', status: 'valid' });

    for (const [method, path] of [['GET', ''], ['POST', '/test']] as const) {
      const res = await call(method, path, admin);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain(KEY);
      expect(text).not.toContain('secret');
    }
  });

  it('is only for people who manage the workspace, and only for their own workspace', async () => {
    expect((await call('GET', '', agent)).status).toBe(403);
    expect((await call('PUT', '', agent, { apiKey: KEY })).status).toBe(403);
    expect((await call('GET', '', outsider)).status).toBeGreaterThanOrEqual(403);
    expect((await call('PUT', '', outsider, { apiKey: KEY })).status).toBeGreaterThanOrEqual(403);
  });

  it('records who changed the key in the audit log, without the key', async () => {
    const rows = await prisma.auditLog.findMany({ where: { tenantId, action: { startsWith: 'llm_key.' } } });
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain(KEY);
  });

  it('removes the key', async () => {
    expect((await call('DELETE', '', admin)).status).toBe(204);
    expect(await (await call('GET', '', admin)).json()).toMatchObject({ configured: false });
  });
});
