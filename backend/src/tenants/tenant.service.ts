import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { withTenant } from '../db/tenantContext';
import { generateApiKey, sha256 } from '../lib/crypto';
import { badRequest, conflict, notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { deleteLogo, logoPublicUrl, putLogo } from '../storage/logoStorage';
import { widgetConfigInput, type CreateApiKeyInput, type CreateTenantInput, type TenantConfigInput, type UpdateApiKeyInput, type WidgetConfigInput } from './config.schema';

export async function createTenant(input: CreateTenantInput) {
  let tenant;
  try {
    tenant = await prisma.tenant.create({ data: { name: input.name, slug: input.slug } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw conflict(`A tenant with slug "${input.slug}" already exists`);
    }
    throw e;
  }
  const config = await withTenant(tenant.id, (tx) =>
    tx.tenantConfig.create({ data: { tenantId: tenant.id, version: 1, ...input.config } }),
  );
  return { tenant, config };
}

/**
 * Permanently deletes a tenant and everything it owns: config versions, widget settings, API keys and their usage,
 * knowledge base (sources, documents, chunks, ingestion jobs, gaps), conversations, messages and queued
 * notifications. Every one of those tables has an ON DELETE CASCADE foreign key to the tenant, so a single delete
 * removes it all atomically; tests walk information_schema so a table added later cannot be forgotten.
 *
 * The slug must be repeated by the caller, as a guard against deleting the wrong tenant.
 */
export async function deleteTenant(id: string, confirmSlug: string) {
  const tenant = await getTenant(id);
  if (confirmSlug !== tenant.slug) throw badRequest(`Type the tenant's slug ("${tenant.slug}") to confirm deletion`);
  await prisma.tenant.delete({ where: { id } });
  // Ids only: no names or customer data in the log.
  logger.warn({ tenantId: id }, 'tenant deleted with all of its data');
  return { id, slug: tenant.slug };
}

/** `suspended` stops the widget keys and signs out the tenant's users at their next request. Data is kept. */
export async function setTenantStatus(id: string, status: 'active' | 'suspended') {
  await getTenant(id);
  return prisma.tenant.update({ where: { id }, data: { status } });
}

export async function listTenants() {
  return prisma.tenant.findMany({ orderBy: { createdAt: 'desc' } });
}

export async function getTenant(id: string) {
  const tenant = await prisma.tenant.findUnique({ where: { id } });
  if (!tenant) throw notFound('Tenant not found');
  return tenant;
}

/** The current config is the highest-versioned row. */
export async function getCurrentConfig(tenantId: string) {
  const config = await withTenant(tenantId, (tx) =>
    tx.tenantConfig.findFirst({ where: { tenantId }, orderBy: { version: 'desc' } }),
  );
  if (!config) throw notFound('Tenant config not found');
  return config;
}

/** Never mutates: inserts a new version so every answer can be traced to the config it used. */
export async function updateConfig(tenantId: string, input: TenantConfigInput) {
  await getTenant(tenantId);
  return withTenant(tenantId, async (tx) => {
    const latest = await tx.tenantConfig.findFirst({ where: { tenantId }, orderBy: { version: 'desc' } });
    return tx.tenantConfig.create({
      data: { tenantId, version: (latest?.version ?? 0) + 1, ...input },
    });
  });
}

export async function listConfigVersions(tenantId: string) {
  await getTenant(tenantId);
  return withTenant(tenantId, (tx) =>
    tx.tenantConfig.findMany({ where: { tenantId }, orderBy: { version: 'desc' } }),
  );
}

/** Quota defaults: browser keys are tighter because anyone can read them from page source. */
const KEY_DEFAULTS = {
  publishable: { rateLimitPerMin: 30, dailyMessageCap: 1000 },
  secret: { rateLimitPerMin: 300, dailyMessageCap: 20_000 },
} as const;

export async function createApiKey(tenantId: string, input: CreateApiKeyInput) {
  await getTenant(tenantId);
  const key = generateApiKey(input.kind);
  const defaults = KEY_DEFAULTS[input.kind];
  const record = await prisma.apiKey.create({
    data: {
      tenantId,
      name: input.name,
      kind: input.kind,
      keyPrefix: key.prefix,
      keyHash: key.hash,
      // Publishable keys are public by design; keeping the value lets the panel show the install snippet again.
      publishableValue: input.kind === 'publishable' ? key.plaintext : null,
      allowedOrigins: input.allowedOrigins,
      rateLimitPerMin: input.rateLimitPerMin ?? defaults.rateLimitPerMin,
      dailyMessageCap: input.dailyMessageCap ?? defaults.dailyMessageCap,
    },
  });
  // A secret key's plaintext is returned exactly once and is never stored.
  return { id: record.id, name: record.name, kind: input.kind, prefix: record.keyPrefix, apiKey: key.plaintext };
}

export async function listApiKeys(tenantId: string) {
  await getTenant(tenantId);
  const keys = await prisma.apiKey.findMany({
    where: { tenantId, revokedAt: null },
    orderBy: { createdAt: 'desc' },
    include: { usage: { where: { day: utcToday() } } },
  });
  return keys.map((k) => ({
    id: k.id,
    name: k.name,
    kind: k.kind as 'publishable' | 'secret',
    prefix: k.keyPrefix,
    // Only publishable keys are ever returned in full.
    publishableKey: k.publishableValue,
    allowedOrigins: k.allowedOrigins,
    rateLimitPerMin: k.rateLimitPerMin,
    dailyMessageCap: k.dailyMessageCap,
    messagesToday: k.usage[0]?.messages ?? 0,
    lastUsedAt: k.lastUsedAt,
    createdAt: k.createdAt,
  }));
}

export async function updateApiKey(tenantId: string, keyId: string, input: UpdateApiKeyInput) {
  const key = await prisma.apiKey.findFirst({ where: { id: keyId, tenantId, revokedAt: null } });
  if (!key) throw notFound('API key not found');
  if (key.kind === 'publishable' && input.allowedOrigins?.length === 0) {
    throw badRequest('A publishable key needs at least one allowed origin');
  }
  await prisma.apiKey.update({ where: { id: keyId }, data: input });
}

export async function revokeApiKey(tenantId: string, keyId: string) {
  const res = await prisma.apiKey.updateMany({
    where: { id: keyId, tenantId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (res.count === 0) throw notFound('API key not found or already revoked');
}

/** Resolves a presented API key to its tenant. Returns null for unknown/revoked keys or suspended tenants. */
export async function resolveApiKey(plaintext: string) {
  const key = await prisma.apiKey.findUnique({
    where: { keyHash: sha256(plaintext) },
    include: { tenant: true },
  });
  if (!key || key.revokedAt || key.tenant.status !== 'active') return null;
  void prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
  return {
    keyId: key.id,
    tenantId: key.tenantId,
    kind: key.kind as 'publishable' | 'secret',
    allowedOrigins: key.allowedOrigins,
    rateLimitPerMin: key.rateLimitPerMin,
    dailyMessageCap: key.dailyMessageCap,
  };
}

const utcToday = () => new Date(new Date().toISOString().slice(0, 10));

/**
 * Counts one message against the key's daily cap in a single atomic statement.
 * Returns false (and does not count) once the cap is reached.
 */
export async function consumeDailyMessage(keyId: string, cap: number): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ messages: number }[]>`
    INSERT INTO api_key_usage (api_key_id, day, messages)
    VALUES (${keyId}::uuid, (now() AT TIME ZONE 'utc')::date, 1)
    ON CONFLICT (api_key_id, day)
    DO UPDATE SET messages = api_key_usage.messages + 1
      WHERE api_key_usage.messages < ${cap}
    RETURNING messages`;
  return rows.length > 0;
}

// ---------------------------------------------------------------------------
// Widget appearance
// ---------------------------------------------------------------------------

export async function getWidgetConfig(tenantId: string) {
  const row = await withTenant(tenantId, (tx) => tx.widgetConfig.findUnique({ where: { tenantId } }));
  // No row yet: the schema defaults, so a brand-new tenant already has a working widget.
  return row ?? { ...widgetConfigInput.parse({}), logoKey: null as string | null };
}

export async function saveWidgetConfig(tenantId: string, input: WidgetConfigInput) {
  await getTenant(tenantId);
  return withTenant(tenantId, (tx) =>
    tx.widgetConfig.upsert({ where: { tenantId }, create: { tenantId, ...input }, update: input }),
  );
}

/** Adds the browser-readable `logoUrl` and hides the internal storage key. */
export function presentWidgetConfig<T extends { logoKey: string | null }>(w: T) {
  const { logoKey, ...rest } = w;
  return { ...rest, logoUrl: logoPublicUrl(logoKey) };
}

/** Uploads a new logo, then removes the previous file. The old file is removed last so a failed upload changes nothing. */
export async function saveWidgetLogo(tenantId: string, buffer: Buffer) {
  await getTenant(tenantId);
  const key = await putLogo(tenantId, buffer);
  const previous = await withTenant(tenantId, async (tx) => {
    const old = await tx.widgetConfig.findUnique({ where: { tenantId }, select: { logoKey: true } });
    await tx.widgetConfig.upsert({ where: { tenantId }, create: { tenantId, logoKey: key }, update: { logoKey: key } });
    return old?.logoKey ?? null;
  });
  if (previous) await deleteLogo(previous).catch((err) => logger.warn({ err, key: previous }, 'could not delete replaced logo'));
  return { logoUrl: logoPublicUrl(key) };
}

export async function removeWidgetLogo(tenantId: string) {
  await getTenant(tenantId);
  const previous = await withTenant(tenantId, async (tx) => {
    const old = await tx.widgetConfig.findUnique({ where: { tenantId }, select: { logoKey: true } });
    if (old?.logoKey) await tx.widgetConfig.update({ where: { tenantId }, data: { logoKey: null } });
    return old?.logoKey ?? null;
  });
  if (previous) await deleteLogo(previous).catch((err) => logger.warn({ err, key: previous }, 'could not delete removed logo'));
}
