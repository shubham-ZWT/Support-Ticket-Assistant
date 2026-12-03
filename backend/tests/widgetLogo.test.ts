import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app';
import { prisma } from '../src/db/prisma';
import { detectLogo, LOGO_MAX_BYTES } from '../src/storage/logoStorage';
import { widgetConfigInput } from '../src/tenants/config.schema';
import { createApiKey, createTenant, getWidgetConfig, removeWidgetLogo, saveWidgetConfig, saveWidgetLogo } from '../src/tenants/tenant.service';

// A real 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const cfg = { tone: 'friendly', instructions: '', language: 'en', alwaysEscalate: [], coverageThreshold: 0.35, confidenceThreshold: 0.7, fallbackMessage: 'fallback' };
const SITE = 'https://shop.example.com';

describe('logo validation', () => {
  it('accepts PNG, JPEG and WebP by their bytes', () => {
    expect(detectLogo(PNG).ext).toBe('png');
    expect(detectLogo(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])).ext).toBe('jpg');
    expect(detectLogo(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')])).ext).toBe('webp');
  });

  it('refuses SVG, text and anything not an image, whatever its name', () => {
    expect(() => detectLogo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toThrow(/PNG, JPG or WebP/);
    expect(() => detectLogo(Buffer.from('just some text, not an image'))).toThrow(/PNG, JPG or WebP/);
  });

  it('refuses a file over the size limit', () => {
    expect(() => detectLogo(Buffer.concat([PNG, Buffer.alloc(LOGO_MAX_BYTES)]))).toThrow(/too large/);
  });
});

describe('launcher settings', () => {
  it('defaults to an icon-only chat launcher and rejects unknown icons or long labels', () => {
    const d = widgetConfigInput.parse({});
    expect(d.launcherIcon).toBe('chat');
    expect(d.launcherLabel).toBe('');
    expect(() => widgetConfigInput.parse({ launcherIcon: 'skull' })).toThrow();
    expect(() => widgetConfigInput.parse({ launcherLabel: 'x'.repeat(41) })).toThrow();
  });
});

describe('logo upload (needs MinIO from docker-compose)', () => {
  let server: Server;
  let base: string;
  let tenantId: string;
  let pk: string;

  const getConfig = async () => (await fetch(base + '/v1/widget-config', { headers: { 'x-api-key': pk, origin: SITE } })).json() as Promise<Record<string, unknown>>;

  beforeAll(async () => {
    server = createApp().listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    tenantId = (await createTenant({ name: 'Logo Co', slug: `logo-${Date.now().toString(36)}`, config: cfg })).tenant.id;
    pk = (await createApiKey(tenantId, { name: 'site', kind: 'publishable', allowedOrigins: [SITE] })).apiKey;
  });

  afterAll(async () => {
    await removeWidgetLogo(tenantId).catch(() => undefined);
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await prisma.$disconnect();
    server.close();
  });

  it('stores the logo, serves it publicly, and exposes it (but not the storage key) in the public config', async () => {
    const { logoUrl } = await saveWidgetLogo(tenantId, PNG);
    expect(logoUrl).toMatch(/\/logos\/.+\.png$/);

    const img = await fetch(logoUrl!);
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/png');

    const config = await getConfig();
    expect(config.logoUrl).toBe(logoUrl);
    expect(config).not.toHaveProperty('logoKey');
  });

  it('keeps the logo when the appearance is saved, and saves the launcher label and icon', async () => {
    await saveWidgetConfig(tenantId, widgetConfigInput.parse({ launcherLabel: 'Ask us anything', launcherIcon: 'headset' }));
    const config = await getConfig();
    expect(config.launcherLabel).toBe('Ask us anything');
    expect(config.launcherIcon).toBe('headset');
    expect(config.logoUrl).toBeTruthy();
  });

  it('replacing the logo deletes the old file, and removing it clears the config', async () => {
    const first = (await getConfig()).logoUrl as string;
    const { logoUrl: second } = await saveWidgetLogo(tenantId, PNG);
    expect(second).not.toBe(first);
    expect((await fetch(first)).status).toBe(404);
    expect((await fetch(second!)).status).toBe(200);

    await removeWidgetLogo(tenantId);
    expect((await fetch(second!)).status).toBe(404);
    expect((await getConfig()).logoUrl).toBeNull();
    expect((await getWidgetConfig(tenantId)).logoKey).toBeNull();
  });
});
