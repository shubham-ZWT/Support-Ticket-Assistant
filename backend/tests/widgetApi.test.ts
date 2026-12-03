import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app';
import { prisma } from '../src/db/prisma';
import { consumeDailyMessage, createApiKey, createTenant, getWidgetConfig, revokeApiKey, saveWidgetConfig } from '../src/tenants/tenant.service';

const cfg = { tone: 'friendly', instructions: '', language: 'en', alwaysEscalate: [], coverageThreshold: 0.35, confidenceThreshold: 0.7, fallbackMessage: 'fallback' };
const suffix = Date.now().toString(36);
const SITE = 'https://shop.example.com';

let server: Server;
let base: string;
let tenantId: string;
let pk: string;
let sk: string;

const get = (path: string, headers: Record<string, string>) => fetch(base + path, { headers });

beforeAll(async () => {
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  tenantId = (await createTenant({ name: 'Widget Co', slug: `widget-${suffix}`, config: cfg })).tenant.id;
  pk = (await createApiKey(tenantId, { name: 'site', kind: 'publishable', allowedOrigins: [SITE, 'https://*.webflow.io'] })).apiKey;
  sk = (await createApiKey(tenantId, { name: 'server', kind: 'secret', allowedOrigins: [] })).apiKey;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  await prisma.$disconnect();
  server.close();
});

describe('key kinds', () => {
  it('uses distinct prefixes', () => {
    expect(pk.startsWith('pk_live_')).toBe(true);
    expect(sk.startsWith('sk_live_')).toBe(true);
  });

  it('publishable key works from an allowed origin and exact-matches it', async () => {
    expect((await get('/v1/widget-config', { 'x-api-key': pk, origin: SITE })).status).toBe(200);
    expect((await get('/v1/widget-config', { 'x-api-key': pk, origin: 'https://my-site.webflow.io' })).status).toBe(200);
  });

  it('publishable key is refused from other origins and when no Origin is sent', async () => {
    expect((await get('/v1/widget-config', { 'x-api-key': pk, origin: 'https://evil.example.org' })).status).toBe(403);
    expect((await get('/v1/widget-config', { 'x-api-key': pk })).status).toBe(403);
  });

  it('a same-origin browser GET (no Origin header) is judged by its own host', async () => {
    const own = base; // http://127.0.0.1:<port>
    const k = await createApiKey(tenantId, { name: 'same-origin', kind: 'publishable', allowedOrigins: [own] });
    expect((await get('/v1/widget-config', { 'x-api-key': k.apiKey, 'sec-fetch-site': 'same-origin' })).status).toBe(200);
    // Not on the allow-list: still refused.
    expect((await get('/v1/widget-config', { 'x-api-key': pk, 'sec-fetch-site': 'same-origin' })).status).toBe(403);
    // A cross-site request with no Origin gets no such leniency.
    expect((await get('/v1/widget-config', { 'x-api-key': k.apiKey, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  });

  it('secret key works server-side but is refused from a browser', async () => {
    expect((await get('/v1/whoami', { 'x-api-key': sk })).status).toBe(200);
    expect((await get('/v1/whoami', { 'x-api-key': sk, origin: SITE })).status).toBe(403);
  });

  it('a publishable key must have at least one allowed origin', async () => {
    const { createApiKeyInput } = await import('../src/tenants/config.schema');
    expect(createApiKeyInput.safeParse({ name: 'x', kind: 'publishable', allowedOrigins: [] }).success).toBe(false);
    expect(createApiKeyInput.safeParse({ name: 'x', kind: 'publishable', allowedOrigins: ['not an origin'] }).success).toBe(false);
  });

  it('a revoked key stops working', async () => {
    const k = await createApiKey(tenantId, { name: 'temp', kind: 'publishable', allowedOrigins: [SITE] });
    expect((await get('/v1/whoami', { 'x-api-key': k.apiKey, origin: SITE })).status).toBe(200);
    await revokeApiKey(tenantId, k.id);
    expect((await get('/v1/whoami', { 'x-api-key': k.apiKey, origin: SITE })).status).toBe(401);
  });
});

describe('widget config', () => {
  it('serves defaults, cacheable, never exposing internals', async () => {
    const res = await get('/v1/widget-config', { 'x-api-key': pk, origin: SITE });
    expect(res.headers.get('cache-control')).toContain('max-age=60');
    expect(res.headers.get('etag')).toBeTruthy();
    const body = await res.json();
    expect(body).toMatchObject({ title: 'Support', primaryColor: '#0b7a68', position: 'right', language: 'en' });
    expect(Object.keys(body)).not.toContain('tenantId');
  });

  it('answers a conditional request with 304', async () => {
    const first = await get('/v1/widget-config', { 'x-api-key': pk, origin: SITE });
    const res = await get('/v1/widget-config', { 'x-api-key': pk, origin: SITE, 'cache-control': 'max-age=0', 'if-none-match': first.headers.get('etag')! });
    expect(res.status).toBe(304);
  });

  it('reflects saved settings and rejects unsafe colours', async () => {
    await saveWidgetConfig(tenantId, { ...(await getWidgetConfig(tenantId)), title: 'Acme Help', primaryColor: '#123abc', suggestedQuestions: ['Where is my order?'] } as never);
    const body = await (await get('/v1/widget-config', { 'x-api-key': pk, origin: SITE })).json();
    expect(body).toMatchObject({ title: 'Acme Help', primaryColor: '#123abc', suggestedQuestions: ['Where is my order?'] });
    const { widgetConfigInput } = await import('../src/tenants/config.schema');
    expect(widgetConfigInput.safeParse({ primaryColor: 'red; background:url(x)' }).success).toBe(false);
  });
});

describe('quotas', () => {
  it('counts messages atomically and stops at the cap', async () => {
    const k = await createApiKey(tenantId, { name: 'capped', kind: 'publishable', allowedOrigins: [SITE], dailyMessageCap: 2 });
    expect(await consumeDailyMessage(k.id, 2)).toBe(true);
    expect(await consumeDailyMessage(k.id, 2)).toBe(true);
    expect(await consumeDailyMessage(k.id, 2)).toBe(false);
  });

  it('returns 429 from /v1/chat once the daily cap is used up', async () => {
    const k = await createApiKey(tenantId, { name: 'capped-http', kind: 'publishable', allowedOrigins: [SITE], dailyMessageCap: 1 });
    await consumeDailyMessage(k.id, 1);
    const res = await fetch(`${base}/v1/chat`, {
      method: 'POST',
      headers: { 'x-api-key': k.apiKey, origin: SITE, 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'hello' }),
    });
    expect(res.status).toBe(429);
    expect((await res.json()).error.code).toBe('quota_exceeded');
  });

  it('limits browser message length', async () => {
    const res = await fetch(`${base}/v1/chat`, {
      method: 'POST',
      headers: { 'x-api-key': pk, origin: SITE, 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'a'.repeat(2001) }),
    });
    expect(res.status).toBe(400);
  });
});

describe('widget files', () => {
  it('serve the loader cross-origin with a short cache, and the hashed panel as immutable', async () => {
    const loader = await fetch(`${base}/widget.js`);
    expect(loader.status).toBe(200);
    expect(loader.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(loader.headers.get('cache-control')).toContain('max-age=300');
    const code = await loader.text();
    const panelFile = /panel\.[0-9a-f]{10}\.js/.exec(code)?.[0];
    expect(panelFile).toBeTruthy();
    const panel = await fetch(`${base}/widget/${panelFile}`);
    expect(panel.status).toBe(200);
    expect(panel.headers.get('cache-control')).toContain('immutable');
  });
});

describe('visitor contact endpoint', () => {
  const post = (path: string, body: unknown) =>
    fetch(base + path, { method: 'POST', headers: { 'x-api-key': pk, origin: SITE, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('stores the address for the right visitor, and keeps it out of what the browser can read', async () => {
    const conv = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return tx.conversation.create({ data: { tenantId, externalUserId: 'visitor-1', status: 'escalated' } });
    });

    const wrongUser = await post(`/v1/conversations/${conv.id}/contact`, { user_id: 'someone-else', email: 'a@example.com' });
    expect(wrongUser.status).toBe(404);
    const bad = await post(`/v1/conversations/${conv.id}/contact`, { user_id: 'visitor-1', email: 'not-an-email' });
    expect(bad.status).toBe(400);

    const ok = await post(`/v1/conversations/${conv.id}/contact`, { user_id: 'visitor-1', email: 'Visitor@Example.com', name: 'Vi' });
    expect(ok.status).toBe(204);

    const view = await fetch(`${base}/v1/conversations/${conv.id}?user_id=visitor-1`, { headers: { 'x-api-key': pk, origin: SITE } });
    const text = await view.text();
    expect(JSON.parse(text)).toMatchObject({ status: 'escalated', needsContact: false });
    expect(text.toLowerCase()).not.toContain('visitor@example.com');

    const stored = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return tx.conversation.findUnique({ where: { id: conv.id } });
    });
    expect(stored).toMatchObject({ contactEmail: 'visitor@example.com', contactName: 'Vi' });
  });
});
