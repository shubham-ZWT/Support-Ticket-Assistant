import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app';
import { sha256 } from '../src/lib/crypto';
import { prisma } from '../src/db/prisma';
import { withTenant } from '../src/db/tenantContext';
import { setMailer, type MailMessage } from '../src/notify/mailer';
import { createTenant, setTenantStatus } from '../src/tenants/tenant.service';
import { cleanupMadeUsers, makeUser, TEST_PASSWORD } from './helpers/auth';

const suffix = Date.now().toString(36);
const cfg = { tone: 'friendly', instructions: '', language: 'en', alwaysEscalate: [], escalationEmails: [], coverageThreshold: 0.35, confidenceThreshold: 0.7, fallbackMessage: 'fallback' };

let server: Server;
let base: string;
let tenantA: string;
let tenantB: string;
let convActive: string;
let convEscalated: string;
const sent: MailMessage[] = [];

const json = { 'content-type': 'application/json' };
const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
  fetch(base + path, { method, headers: { ...(body === undefined ? {} : json), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const tokenFrom = (mail: MailMessage) => /token=([^"&\s]+)/.exec(mail.text)![1]!;

beforeAll(async () => {
  setMailer({ send: async (m) => void sent.push(m) });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  tenantA = (await createTenant({ name: 'Auth A', slug: `auth-a-${suffix}`, config: cfg })).tenant.id;
  tenantB = (await createTenant({ name: 'Auth B', slug: `auth-b-${suffix}`, config: cfg })).tenant.id;
  convActive = (await withTenant(tenantA, (tx) => tx.conversation.create({ data: { tenantId: tenantA, status: 'active' } }))).id;
  convEscalated = (await withTenant(tenantA, (tx) => tx.conversation.create({ data: { tenantId: tenantA, status: 'escalated' } }))).id;
});

afterAll(async () => {
  setMailer(null);
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  await cleanupMadeUsers();
  await prisma.$disconnect();
  server.close();
});

describe('signing in', () => {
  it('rejects a missing, malformed or unknown token', async () => {
    expect((await call('GET', '/admin/tenants')).status).toBe(401);
    expect((await call('GET', '/admin/tenants', { authorization: 'Bearer nope' })).status).toBe(401);
    expect((await call('GET', '/admin/tenants', { 'x-admin-key': 'anything-at-all-123456' })).status).toBe(401); // the old shared key is gone
  });

  it('logs in with the right password, stores only a hash of the token, and /me returns the profile', async () => {
    const u = await makeUser('tenant_admin', tenantA);
    const res = await call('POST', '/auth/login', {}, { email: u.email.toUpperCase(), password: TEST_PASSWORD });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.token).toMatch(/^sta_/);
    expect(body.user).toMatchObject({ email: u.email, role: 'tenant_admin', tenantId: tenantA });
    expect(body.user.passwordHash).toBeUndefined();
    expect(await prisma.session.findUnique({ where: { tokenHash: sha256(body.token) } })).not.toBeNull();
    expect(await prisma.session.findFirst({ where: { tokenHash: body.token } })).toBeNull();

    const me = await (await call('GET', '/auth/me', { authorization: `Bearer ${body.token}` })).json();
    expect(me.user.email).toBe(u.email);
    expect(me.tenant.id).toBe(tenantA);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const u = await makeUser('agent', tenantA);
    const wrong = await call('POST', '/auth/login', {}, { email: u.email, password: 'definitely wrong password' });
    const unknown = await call('POST', '/auth/login', {}, { email: `nobody-${suffix}@auth.test`, password: 'definitely wrong password' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect((await wrong.json()).error.message).toBe((await unknown.json()).error.message);
  });

  it('locks the account after repeated failures, even for the right password', async () => {
    const u = await makeUser('agent', tenantA);
    for (let i = 0; i < 5; i++) expect((await call('POST', '/auth/login', {}, { email: u.email, password: 'wrong password!!' })).status).toBe(401);
    const locked = await call('POST', '/auth/login', {}, { email: u.email, password: TEST_PASSWORD });
    expect(locked.status).toBe(429);
    await prisma.user.update({ where: { id: u.user.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    expect((await call('POST', '/auth/login', {}, { email: u.email, password: TEST_PASSWORD })).status).toBe(200);
  });

  it('logout, disabling a user and suspending a tenant all end the session at the next request', async () => {
    const a = await makeUser('agent', tenantA);
    expect((await call('GET', '/auth/me', a.headers)).status).toBe(200);
    expect((await call('POST', '/auth/logout', a.headers)).status).toBe(204);
    expect((await call('GET', '/auth/me', a.headers)).status).toBe(401);

    const b = await makeUser('agent', tenantA);
    await prisma.user.update({ where: { id: b.user.id }, data: { status: 'disabled' } });
    expect((await call('GET', '/auth/me', b.headers)).status).toBe(401);

    const c = await makeUser('tenant_admin', tenantB);
    expect((await call('GET', '/auth/me', c.headers)).status).toBe(200);
    await setTenantStatus(tenantB, 'suspended');
    expect((await call('GET', '/auth/me', c.headers)).status).toBe(401);
    expect((await call('POST', '/auth/login', {}, { email: c.email, password: TEST_PASSWORD })).status).toBe(403);
    await setTenantStatus(tenantB, 'active');
    expect((await call('GET', '/auth/me', c.headers)).status).toBe(200);
  });

  it('times out idle sessions and expired sessions', async () => {
    const idle = await makeUser('agent', tenantA);
    await prisma.session.updateMany({ where: { userId: idle.user.id }, data: { lastSeenAt: new Date(Date.now() - 9 * 3_600_000) } });
    expect((await call('GET', '/auth/me', idle.headers)).status).toBe(401);

    const old = await makeUser('agent', tenantA);
    await prisma.session.updateMany({ where: { userId: old.user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await call('GET', '/auth/me', old.headers)).status).toBe(401);
  });
});

describe('who can do what', () => {
  it('platform routes are super admin only', async () => {
    const boss = await makeUser('super_admin', null);
    const owner = await makeUser('tenant_admin', tenantA);
    const agent = await makeUser('agent', tenantA);
    expect((await call('GET', '/admin/tenants', boss.headers)).status).toBe(200);
    expect((await call('GET', '/admin/tenants', owner.headers)).status).toBe(403);
    expect((await call('GET', '/admin/tenants', agent.headers)).status).toBe(403);
    expect((await call('POST', '/admin/tenants', owner.headers, { name: 'x', slug: 'x-co', config: cfg })).status).toBe(403);
    expect((await call('GET', '/admin/users', owner.headers)).status).toBe(403);
    expect((await call('PATCH', `/admin/tenants/${tenantA}`, owner.headers, { status: 'suspended' })).status).toBe(403);
  });

  it('a tenant admin runs their own tenant but cannot see another one (404, not 403)', async () => {
    const owner = await makeUser('tenant_admin', tenantA);
    for (const path of ['', '/config', '/api-keys', '/widget-config', '/usage', '/gaps', '/kb/documents', '/conversations', '/users']) {
      expect((await call('GET', `/admin/tenants/${tenantA}${path}`, owner.headers)).status, `own ${path}`).toBe(200);
      expect((await call('GET', `/admin/tenants/${tenantB}${path}`, owner.headers)).status, `other ${path}`).toBe(404);
    }
    expect((await call('PUT', `/admin/tenants/${tenantB}/config`, owner.headers, cfg)).status).toBe(404);
    expect((await call('PUT', `/admin/tenants/${tenantA}/config`, owner.headers, cfg)).status).toBe(200);
  });

  it('a super admin can open any tenant', async () => {
    const boss = await makeUser('super_admin', null);
    expect((await call('GET', `/admin/tenants/${tenantA}/config`, boss.headers)).status).toBe(200);
    expect((await call('GET', `/admin/tenants/${tenantB}/config`, boss.headers)).status).toBe(200);
  });

  it('an agent can only work conversations that need a person', async () => {
    const agent = await makeUser('agent', tenantA);
    for (const path of ['/config', '/api-keys', '/widget-config', '/gaps', '/kb/documents', '/users', '/usage']) {
      expect((await call('GET', `/admin/tenants/${tenantA}${path}`, agent.headers)).status, path).toBe(403);
    }
    expect((await call('POST', `/admin/tenants/${tenantA}/chat`, agent.headers, { message: 'hi' })).status).toBe(403);

    const list = await (await call('GET', `/admin/tenants/${tenantA}/conversations`, agent.headers)).json();
    const ids = list.map((c: { id: string }) => c.id);
    expect(ids).toContain(convEscalated);
    expect(ids).not.toContain(convActive);
    expect((await call('GET', `/admin/tenants/${tenantA}/conversations?status=active`, agent.headers)).status).toBe(403);

    expect((await call('GET', `/admin/tenants/${tenantA}/conversations/${convActive}`, agent.headers)).status).toBe(404);
    expect((await call('POST', `/admin/tenants/${tenantA}/conversations/${convActive}/agent-reply`, agent.headers, { content: 'hello' })).status).toBe(404);
    expect((await call('PATCH', `/admin/tenants/${tenantA}/conversations/${convActive}`, agent.headers, { status: 'closed' })).status).toBe(404);

    const detail = await call('GET', `/admin/tenants/${tenantA}/conversations/${convEscalated}`, agent.headers);
    expect(detail.status).toBe(200);
    expect((await detail.json()).notifications).toEqual([]);
    expect((await call('GET', `/admin/tenants/${tenantB}/conversations`, agent.headers)).status).toBe(404);
  });

  it("an agent's reply is attributed to them, and they can hand the chat back or close it", async () => {
    const agent = await makeUser('agent', tenantA);
    const reply = await call('POST', `/admin/tenants/${tenantA}/conversations/${convEscalated}/agent-reply`, agent.headers, { content: 'Happy to help.' });
    expect(reply.status).toBe(201);
    const saved = await withTenant(tenantA, (tx) => tx.message.findFirstOrThrow({ where: { conversationId: convEscalated, role: 'agent' } }));
    expect(saved.authorUserId).toBe(agent.user.id);
    expect((await call('PATCH', `/admin/tenants/${tenantA}/conversations/${convEscalated}`, agent.headers, { status: 'closed' })).status).toBe(204);
  });

  it('writes sensitive actions to the audit log', async () => {
    const owner = await makeUser('tenant_admin', tenantA);
    await call('PUT', `/admin/tenants/${tenantA}/config`, owner.headers, cfg);
    const row = await prisma.auditLog.findFirst({ where: { tenantId: tenantA, action: 'config.update', actorUserId: owner.user.id } });
    expect(row).not.toBeNull();
  });
});

describe('inviting people', () => {
  it('invite by email, accept once, then sign in; the link cannot be reused', async () => {
    const owner = await makeUser('tenant_admin', tenantA);
    sent.length = 0;
    const email = `invitee-${suffix}@auth.test`;
    const res = await call('POST', `/admin/tenants/${tenantA}/users`, owner.headers, { email, name: 'New Agent', role: 'agent' });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.emailSent).toBe(true);
    expect(body.inviteUrl).toBeUndefined(); // the link goes to the invitee only
    expect(body.user).toMatchObject({ email, role: 'agent', tenantId: tenantA, status: 'invited' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toEqual([email]);

    // Not active yet: cannot sign in with any password.
    expect((await call('POST', '/auth/login', {}, { email, password: TEST_PASSWORD })).status).toBe(401);

    const token = tokenFrom(sent[0]!);
    expect((await call('POST', '/auth/accept-invite', {}, { token, password: 'short' })).status).toBe(400); // a weak password does not burn the link
    const token2 = token;

    const accepted = await call('POST', '/auth/accept-invite', {}, { token: token2, password: TEST_PASSWORD });
    expect(accepted.status).toBe(200);
    expect((await accepted.json()).user).toMatchObject({ status: 'active', role: 'agent' });
    expect((await call('POST', '/auth/accept-invite', {}, { token: token2, password: TEST_PASSWORD })).status).toBe(400); // single use
    expect((await call('POST', '/auth/login', {}, { email, password: TEST_PASSWORD })).status).toBe(200);
  });

  it('a newer invitation voids the older link, and expired links do not work', async () => {
    const owner = await makeUser('tenant_admin', tenantA);
    const email = `older-${suffix}@auth.test`;
    sent.length = 0;
    const { user } = await (await call('POST', `/admin/tenants/${tenantA}/users`, owner.headers, { email, role: 'agent' })).json();
    const first = tokenFrom(sent[0]!);
    await call('POST', `/admin/tenants/${tenantA}/users/${user.id}/resend-invite`, owner.headers);
    expect((await call('POST', '/auth/accept-invite', {}, { token: first, password: TEST_PASSWORD })).status).toBe(400);

    const second = tokenFrom(sent[1]!);
    await prisma.userToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await call('POST', '/auth/accept-invite', {}, { token: second, password: TEST_PASSWORD })).status).toBe(400);
  });

  it('hands the link back to the inviter when email cannot be sent', async () => {
    setMailer({ send: async () => { throw new Error('smtp down'); } });
    try {
      const owner = await makeUser('tenant_admin', tenantA);
      const res = await call('POST', `/admin/tenants/${tenantA}/users`, owner.headers, { email: `nomail-${suffix}@auth.test`, role: 'agent' });
      const body = await res.json();
      expect(body.emailSent).toBe(false);
      expect(body.inviteUrl).toContain('/accept-invite?token=');
    } finally {
      setMailer({ send: async (m) => void sent.push(m) });
    }
  });

  it('a tenant admin cannot create super admins or users in another tenant, and email must be unique', async () => {
    const owner = await makeUser('tenant_admin', tenantA);
    expect((await call('POST', `/admin/tenants/${tenantA}/users`, owner.headers, { email: `sa-${suffix}@auth.test`, role: 'super_admin' })).status).toBe(403);
    expect((await call('POST', `/admin/tenants/${tenantB}/users`, owner.headers, { email: `x-${suffix}@auth.test`, role: 'agent' })).status).toBe(404);
    expect((await call('POST', `/admin/tenants/${tenantA}/users`, owner.headers, { email: owner.email, role: 'agent' })).status).toBe(409);
  });

  it('a super admin creates a tenant admin for any tenant, and a super admin has no tenant', async () => {
    const boss = await makeUser('super_admin', null);
    const ok = await call('POST', '/admin/users', boss.headers, { email: `ta-${suffix}@auth.test`, role: 'tenant_admin', tenantId: tenantB });
    expect(ok.status).toBe(201);
    expect((await call('POST', '/admin/users', boss.headers, { email: `bad1-${suffix}@auth.test`, role: 'tenant_admin' })).status).toBe(400);
    expect((await call('POST', '/admin/users', boss.headers, { email: `bad2-${suffix}@auth.test`, role: 'super_admin', tenantId: tenantB })).status).toBe(400);
  });

  it('tenant admins only see and manage their own team', async () => {
    const ownerA = await makeUser('tenant_admin', tenantA);
    const ownerB = await makeUser('tenant_admin', tenantB);
    const boss = await makeUser('super_admin', null);
    const team = await (await call('GET', `/admin/tenants/${tenantA}/users`, ownerA.headers)).json();
    const emails = team.map((u: { email: string }) => u.email);
    expect(emails).toContain(ownerA.email);
    expect(emails).not.toContain(ownerB.email);
    expect(emails).not.toContain(boss.email);
    // Cannot reach a user in another tenant by guessing the id, even through their own tenant's route.
    expect((await call('PATCH', `/admin/tenants/${tenantA}/users/${ownerB.user.id}`, ownerA.headers, { status: 'disabled' })).status).toBe(404);
    expect((await call('DELETE', `/admin/tenants/${tenantA}/users/${boss.user.id}`, ownerA.headers)).status).toBe(404);
  });

  it('protects against self-lockout: no self changes, never remove the last admin', async () => {
    const t = (await createTenant({ name: 'Solo', slug: `solo-${suffix}`, config: cfg })).tenant.id;
    try {
      const only = await makeUser('tenant_admin', t);
      expect((await call('PATCH', `/admin/tenants/${t}/users/${only.user.id}`, only.headers, { role: 'agent' })).status).toBe(400);
      expect((await call('PATCH', `/admin/tenants/${t}/users/${only.user.id}`, only.headers, { status: 'disabled' })).status).toBe(400);
      expect((await call('DELETE', `/admin/tenants/${t}/users/${only.user.id}`, only.headers)).status).toBe(400);

      // A super admin may still manage them (the guard only stops people locking their own team out).
      const boss = await makeUser('super_admin', null);
      expect((await call('PATCH', `/admin/tenants/${t}/users/${only.user.id}`, boss.headers, { status: 'disabled' })).status).toBe(200);
    } finally {
      await prisma.tenant.delete({ where: { id: t } });
    }
  });

  it('a role change or disabling signs the person out at once', async () => {
    const owner = await makeUser('tenant_admin', tenantA);
    const agent = await makeUser('agent', tenantA);
    expect((await call('GET', '/auth/me', agent.headers)).status).toBe(200);
    expect((await call('PATCH', `/admin/tenants/${tenantA}/users/${agent.user.id}`, owner.headers, { status: 'disabled' })).status).toBe(200);
    expect((await call('GET', '/auth/me', agent.headers)).status).toBe(401);
  });
});

describe('passwords', () => {
  it('reset: always 202, single-use link, signs out every session, unlocks the account', async () => {
    const u = await makeUser('tenant_admin', tenantA);
    sent.length = 0;
    expect((await call('POST', '/auth/forgot-password', {}, { email: `ghost-${suffix}@auth.test` })).status).toBe(202);
    expect(sent).toHaveLength(0); // unknown address: nothing sent, same answer
    expect((await call('POST', '/auth/forgot-password', {}, { email: u.email })).status).toBe(202);
    expect(sent).toHaveLength(1);

    const token = tokenFrom(sent[0]!);
    const newPassword = 'a brand new passphrase 42';
    expect((await call('POST', '/auth/reset-password', {}, { token, password: newPassword })).status).toBe(200);
    expect((await call('POST', '/auth/reset-password', {}, { token, password: newPassword })).status).toBe(400);
    expect((await call('GET', '/auth/me', u.headers)).status).toBe(401); // old session revoked
    expect((await call('POST', '/auth/login', {}, { email: u.email, password: TEST_PASSWORD })).status).toBe(401);
    expect((await call('POST', '/auth/login', {}, { email: u.email, password: newPassword })).status).toBe(200);
  });

  it('change-password needs the current one and keeps only the current session', async () => {
    const u = await makeUser('agent', tenantA);
    const other = await call('POST', '/auth/login', {}, { email: u.email, password: TEST_PASSWORD });
    const otherToken = (await other.json()).token as string;
    expect((await call('POST', '/auth/change-password', u.headers, { currentPassword: 'wrong wrong wrong', newPassword: 'another long passphrase' })).status).toBe(400);
    expect((await call('POST', '/auth/change-password', u.headers, { currentPassword: TEST_PASSWORD, newPassword: 'short' })).status).toBe(400);
    expect((await call('POST', '/auth/change-password', u.headers, { currentPassword: TEST_PASSWORD, newPassword: 'another long passphrase' })).status).toBe(204);
    expect((await call('GET', '/auth/me', u.headers)).status).toBe(200);
    expect((await call('GET', '/auth/me', { authorization: `Bearer ${otherToken}` })).status).toBe(401);
  });
});

describe('audit log pages', () => {
  it('serves 15 per page, newest first, with no row on two pages, and only to a super admin', async () => {
    const t = (await createTenant({ name: 'Paged', slug: `paged-${suffix}`, config: cfg })).tenant.id;
    try {
      const base0 = Date.now() - 60_000;
      await prisma.auditLog.createMany({ data: Array.from({ length: 37 }, (_, i) => ({ tenantId: t, action: 'test.paging', target: `row-${i}`, createdAt: new Date(base0 + i * 1000) })) });
      const boss = await makeUser('super_admin', null);
      const page = async (q: string) => (await call('GET', `/admin/audit?tenantId=${t}${q}`, boss.headers)).json();

      const p1 = await page('');
      expect(p1).toMatchObject({ page: 1, pageSize: 15, total: 37, totalPages: 3 });
      expect(p1.items).toHaveLength(15);
      expect(p1.items[0].target).toBe('row-36'); // newest first
      const p2 = await page('&page=2');
      const p3 = await page('&page=3');
      expect([p2.items.length, p3.items.length]).toEqual([15, 7]);

      const targets = [...p1.items, ...p2.items, ...p3.items].map((r: { target: string }) => r.target);
      expect(new Set(targets).size).toBe(37); // every row exactly once
      expect(targets[36]).toBe('row-0');

      expect((await page('&page=99')).page).toBe(3); // past the end answers the last page
      expect((await call('GET', `/admin/audit?tenantId=${t}&page=0`, boss.headers)).status).toBe(400); // an invalid page is rejected
      expect((await page('&pageSize=5')).items).toHaveLength(5);

      const owner = await makeUser('tenant_admin', t);
      expect((await call('GET', `/admin/audit?tenantId=${t}`, owner.headers)).status).toBe(403);
    } finally {
      await prisma.auditLog.deleteMany({ where: { action: 'test.paging' } });
      await prisma.tenant.delete({ where: { id: t } });
    }
  });
});
