import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app';
import { ipKey } from '../src/api/middleware/rateLimit';
import { env } from '../src/config/env';
import { prisma } from '../src/db/prisma';
import { createTenant } from '../src/tenants/tenant.service';
import { cleanupMadeUsers, makeUser } from './helpers/auth';

const SECRET = 'test-panel-secret-0123456789';
const suffix = Date.now().toString(36);
const cfg = { tone: 'friendly', instructions: '', language: 'en', alwaysEscalate: [], escalationEmails: [], coverageThreshold: 0.35, confidenceThreshold: 0.7, fallbackMessage: 'fallback' };

let server: Server;
let base: string;
let tenantId: string;
const original = { ...env };
const LIMITS = ['RATE_LIMIT_V1_IP_PER_MIN', 'RATE_LIMIT_ADMIN_IP_PER_MIN', 'RATE_LIMIT_ADMIN_USER_PER_MIN', 'RATE_LIMIT_HEAVY_PER_MIN', 'RATE_LIMIT_AUTH_PER_10MIN'] as const;
const setLimit = (name: (typeof LIMITS)[number], value: number) => ((env as Record<string, unknown>)[name] = value);

/** The headers the panel's server adds to say which visitor it is acting for. */
const asVisitor = (ip: string, secret = SECRET) => ({ 'x-panel-secret': secret, 'x-client-ip': ip });
const json = { 'content-type': 'application/json' };
const login = (headers: Record<string, string>) =>
  fetch(`${base}/auth/login`, { method: 'POST', headers: { ...json, ...headers }, body: JSON.stringify({ email: `nobody-${suffix}@rate.test`, password: 'not the password' }) });
const get = (path: string, headers: Record<string, string>) => fetch(base + path, { headers });

beforeAll(async () => {
  (env as Record<string, unknown>).PANEL_PROXY_SECRET = SECRET;
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  tenantId = (await createTenant({ name: 'Rate Co', slug: `rate-${suffix}`, config: cfg })).tenant.id;
});

afterEach(() => {
  for (const name of LIMITS) setLimit(name, 100_000);
});

afterAll(async () => {
  Object.assign(env, original);
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  await cleanupMadeUsers();
  await prisma.$disconnect();
  server.close();
});

describe('which address is counted', () => {
  it('counts attempts per visitor, not per panel server, and answers 429 with a retry hint', async () => {
    setLimit('RATE_LIMIT_AUTH_PER_10MIN', 3);
    for (let i = 0; i < 3; i++) expect((await login(asVisitor('198.51.100.10'))).status).toBe(401);
    const blocked = await login(asVisitor('198.51.100.10'));
    expect(blocked.status).toBe(429);
    expect((await blocked.json()).error.code).toBe('rate_limited');
    expect(blocked.headers.get('retry-after')).toBeTruthy();
    // Someone else, arriving through the very same panel server, is not affected.
    expect((await login(asVisitor('198.51.100.11'))).status).toBe(401);
  });

  it('ignores x-client-ip unless the panel secret is right, so the header cannot dodge or shift a limit', async () => {
    setLimit('RATE_LIMIT_AUTH_PER_10MIN', 3);
    // A different claimed address each time, but no valid secret: all of it lands on the real connection.
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await login(asVisitor(`198.51.100.${50 + i}`, 'wrong-secret-wrong-secret'))).status);
    expect(statuses).toEqual([401, 401, 401, 429]);
    // A made-up header does not frame another address either: that visitor still has their whole budget.
    expect((await login(asVisitor('198.51.100.50'))).status).toBe(401);
  });

  it('puts IPv6 addresses of one /64 in a single bucket', async () => {
    setLimit('RATE_LIMIT_AUTH_PER_10MIN', 3);
    for (const last of ['1', '2', '3']) expect((await login(asVisitor(`2001:db8:aaaa:1::${last}`))).status).toBe(401);
    expect((await login(asVisitor('2001:db8:aaaa:1:ffff::9'))).status).toBe(429); // same /64, new address
    expect((await login(asVisitor('2001:db8:aaaa:2::1'))).status).toBe(401); // another /64
  });

  it('normalises keys', () => {
    expect(ipKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(ipKey('203.0.113.7')).toBe('203.0.113.7');
    expect(ipKey('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(ipKey('2001:db8::1')).toBe('2001:db8::/64');
    expect(ipKey(undefined)).toBe('unknown');
  });
});

describe('the admin API', () => {
  it('refuses a flood from one address before it even looks up the session', async () => {
    setLimit('RATE_LIMIT_ADMIN_IP_PER_MIN', 3);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await get('/admin/tenants', { ...asVisitor('198.51.100.20'), authorization: `Bearer garbage-${i}` })).status);
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
  });

  it('limits each signed-in user separately, whatever address they use', async () => {
    setLimit('RATE_LIMIT_ADMIN_USER_PER_MIN', 3);
    const a = await makeUser('super_admin', null);
    const b = await makeUser('super_admin', null);
    const statuses: number[] = [];
    // The same person from a new address every time still runs into their own limit.
    for (let i = 0; i < 5; i++) statuses.push((await get('/admin/tenants', { ...a.headers, ...asVisitor(`198.51.100.${100 + i}`) })).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    // A colleague on the same address is not held up.
    expect((await get('/admin/tenants', { ...b.headers, ...asVisitor('198.51.100.100') })).status).toBe(200);
  });

  it('gives the costly calls (chat, uploads, search) one shared, smaller budget per user', async () => {
    setLimit('RATE_LIMIT_HEAVY_PER_MIN', 2);
    const owner = await makeUser('tenant_admin', tenantId);
    const other = await makeUser('tenant_admin', tenantId);
    // Invalid bodies are rejected before any model call, but each attempt still counts against the budget.
    const chat = () => fetch(`${base}/admin/tenants/${tenantId}/chat`, { method: 'POST', headers: { ...owner.headers }, body: JSON.stringify({}) });
    const preview = () => fetch(`${base}/admin/tenants/${tenantId}/kb/preview`, { method: 'POST', headers: { authorization: owner.headers.authorization } });
    expect([(await chat()).status, (await preview()).status]).toEqual([400, 400]);
    expect((await chat()).status).toBe(429);
    expect((await preview()).status).toBe(429);
    // Reading is not "heavy", and a colleague has a budget of their own.
    expect((await get(`/admin/tenants/${tenantId}/kb/documents`, owner.headers)).status).toBe(200);
    expect((await fetch(`${base}/admin/tenants/${tenantId}/chat`, { method: 'POST', headers: other.headers, body: JSON.stringify({}) })).status).toBe(400);
  });
});

describe('the audit log', () => {
  it('records the visitor address the panel vouched for', async () => {
    const u = await makeUser('agent', tenantId, { email: `audit-ip-${suffix}@rate.test` });
    const res = await fetch(`${base}/auth/login`, { method: 'POST', headers: { ...json, ...asVisitor('198.51.100.77') }, body: JSON.stringify({ email: u.email, password: 'correct horse battery staple' }) });
    expect(res.status).toBe(200);
    const row = await prisma.auditLog.findFirst({ where: { action: 'auth.login', actorUserId: u.user.id }, orderBy: { createdAt: 'desc' } });
    expect(row?.ip).toBe('198.51.100.77');
  });
});
