import Anthropic from '@anthropic-ai/sdk';
import type { z } from 'zod/v4';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { withTenant } from '../db/tenantContext';
import { badRequest, HttpError, notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { open, seal } from '../secrets/vault';
import { isBudgetExhausted } from '../usage/budget';
import { createAnthropicLlm, getLlm } from './anthropic';
import { sendKeyProblemEmail } from './keyAlerts';
import { LlmUnavailableError, type KeySource, type LlmClient, type StructuredRequest, type StructuredResult } from './types';

/**
 * A tenant's own Anthropic key: stored encrypted, used instead of ours while it works.
 *
 * What happens when it stops working (rejected, or the account is out of credit) is decided by the tenant:
 *   - default: nothing silently switches to our key. The key is marked invalid, the team is emailed once, and chats
 *     go to a person (the same safe path as any model outage) until they replace or re-test the key.
 *   - "use platform key as backup" (opt-in): calls fall back to our key, which then counts against our budget.
 */

export interface KeyStatus {
  configured: boolean;
  /** `sk-ant-…ab12`, never more than the last four characters. */
  masked: string | null;
  status: 'valid' | 'invalid' | null;
  statusMessage: string | null;
  verifiedAt: Date | null;
  lastUsedAt: Date | null;
  useBackupKey: boolean;
  updatedAt: Date | null;
}

const KEY_SHAPE = /^sk-ant-[A-Za-z0-9_-]{20,300}$/;
const mask = (last4: string) => `sk-ant-…${last4}`;

// ---- talking to Anthropic -------------------------------------------------------------------

type ClientFactory = (apiKey: string) => Pick<Anthropic, 'messages'>;
const realClient: ClientFactory = (apiKey) => new Anthropic({ apiKey, maxRetries: 1 });
let makeClient: ClientFactory = realClient;
/** Tests replace the real Anthropic client. */
export const __setClientFactory = (f: ClientFactory | null) => {
  makeClient = f ?? realClient;
  cache.clear();
};

/** Does Anthropic accept this key? One tiny call on the cheap model. */
async function verifyKey(apiKey: string): Promise<{ ok: true } | { ok: false; message: string; definitive: boolean }> {
  try {
    await makeClient(apiKey).messages.create({ model: env.CLASSIFIER_MODEL, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] });
    return { ok: true };
  } catch (err) {
    const problem = keyProblem(err);
    if (problem) return { ok: false, message: problem, definitive: true };
    return { ok: false, message: 'Could not reach Anthropic to check the key. Try again in a moment.', definitive: false };
  }
}

/** A message when the error means "this key cannot be used" (as opposed to a passing network or overload problem). */
export function keyProblem(err: unknown): string | null {
  const cause = err instanceof LlmUnavailableError ? err.cause : err;
  if (!(cause instanceof Anthropic.APIError)) return null;
  if (cause.status === 401) return 'Anthropic rejected this API key.';
  if (cause.status === 403) return 'This API key is not allowed to use the model.';
  if (cause.status === 400 && /credit balance/i.test(cause.message)) return 'The Anthropic account behind this key is out of credit.';
  return null;
}

// ---- stored key, cached briefly ---------------------------------------------------------------

interface Cached {
  at: number;
  row: { status: string; useBackupKey: boolean; secret: string } | null;
  llm: LlmClient | null;
}
const cache = new Map<string, Cached>();
const CACHE_MS = 30_000;
const forget = (tenantId: string) => void cache.delete(tenantId);

const touched = new Map<string, number>();
function touch(tenantId: string) {
  const now = Date.now();
  if ((touched.get(tenantId) ?? 0) > now - 60_000) return;
  touched.set(tenantId, now);
  void withTenant(tenantId, (tx) => tx.tenantLlmKey.updateMany({ where: { tenantId }, data: { lastUsedAt: new Date() } })).catch(() => undefined);
}

export async function getKeyStatus(tenantId: string): Promise<KeyStatus> {
  const row = await withTenant(tenantId, (tx) =>
    tx.tenantLlmKey.findUnique({
      where: { tenantId },
      select: { last4: true, status: true, statusMessage: true, verifiedAt: true, lastUsedAt: true, useBackupKey: true, updatedAt: true },
    }),
  );
  if (!row) return { configured: false, masked: null, status: null, statusMessage: null, verifiedAt: null, lastUsedAt: null, useBackupKey: false, updatedAt: null };
  return {
    configured: true,
    masked: mask(row.last4),
    status: row.status === 'invalid' ? 'invalid' : 'valid',
    statusMessage: row.statusMessage,
    verifiedAt: row.verifiedAt,
    lastUsedAt: row.lastUsedAt,
    useBackupKey: row.useBackupKey,
    updatedAt: row.updatedAt,
  };
}

/** Checks the key with Anthropic and stores it encrypted. A key Anthropic rejects is never stored. */
export async function saveKey(tenantId: string, apiKey: string, userId: string | null): Promise<KeyStatus> {
  if (!(await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true } }))) throw notFound('Tenant not found');
  const key = apiKey.trim();
  if (!KEY_SHAPE.test(key)) throw badRequest('That does not look like an Anthropic API key (it starts with sk-ant-).');
  const check = await verifyKey(key);
  if (!check.ok) {
    if (check.definitive) throw badRequest(check.message);
    throw new HttpError(502, check.message, 'anthropic_unreachable');
  }
  const secret = await seal(key, tenantId);
  const data = { secret, last4: key.slice(-4), status: 'valid', statusMessage: null, verifiedAt: new Date(), createdBy: userId };
  await withTenant(tenantId, (tx) => tx.tenantLlmKey.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data }));
  forget(tenantId);
  return getKeyStatus(tenantId);
}

export async function removeKey(tenantId: string): Promise<void> {
  await withTenant(tenantId, (tx) => tx.tenantLlmKey.deleteMany({ where: { tenantId } }));
  forget(tenantId);
}

export async function setBackup(tenantId: string, useBackupKey: boolean): Promise<KeyStatus> {
  const done = await withTenant(tenantId, (tx) => tx.tenantLlmKey.updateMany({ where: { tenantId }, data: { useBackupKey } }));
  if (done.count === 0) throw badRequest('Add your own API key first.');
  forget(tenantId);
  return getKeyStatus(tenantId);
}

/** Re-checks the stored key (for example after topping up credit) and marks it valid or invalid. */
export async function testKey(tenantId: string): Promise<KeyStatus> {
  const row = await withTenant(tenantId, (tx) => tx.tenantLlmKey.findUnique({ where: { tenantId }, select: { secret: true } }));
  if (!row) throw badRequest('Add your own API key first.');
  const check = await verifyKey(await open(row.secret, tenantId));
  if (!check.ok && !check.definitive) throw new HttpError(502, check.message, 'anthropic_unreachable');
  await withTenant(tenantId, (tx) =>
    tx.tenantLlmKey.updateMany({
      where: { tenantId },
      data: check.ok ? { status: 'valid', statusMessage: null, verifiedAt: new Date() } : { status: 'invalid', statusMessage: check.message },
    }),
  );
  forget(tenantId);
  return getKeyStatus(tenantId);
}

/** Called when a live call shows the key is unusable. Only the call that flips valid -> invalid sends the email. */
async function markFailed(tenantId: string, message: string) {
  forget(tenantId);
  const flipped = await withTenant(tenantId, (tx) => tx.tenantLlmKey.updateMany({ where: { tenantId, status: 'valid' }, data: { status: 'invalid', statusMessage: message } }));
  if (flipped.count > 0) {
    logger.warn({ tenantId, reason: message }, 'tenant Anthropic key stopped working');
    void sendKeyProblemEmail(tenantId, message);
  }
}

// ---- which key serves a request -----------------------------------------------------------------

function tenantClient(tenantId: string, own: LlmClient, backup: boolean): LlmClient {
  return {
    async structured<S extends z.ZodType>(req: StructuredRequest<S>): Promise<StructuredResult<z.infer<S>>> {
      try {
        const res = await own.structured(req);
        touch(tenantId);
        return { ...res, keySource: 'own' };
      } catch (err) {
        const problem = keyProblem(err);
        if (!problem) throw err; // a passing outage: handled like any other, the key stays valid
        await markFailed(tenantId, problem);
        return fallBack(tenantId, backup, req, err);
      }
    },
  };
}

/** The tenant's key is unusable: our key only if they opted in (and only while our budget for them allows it). */
async function fallBack<S extends z.ZodType>(tenantId: string, backup: boolean, req: StructuredRequest<S>, cause: unknown): Promise<StructuredResult<z.infer<S>>> {
  if (backup && !(await isBudgetExhausted(tenantId))) {
    const res = await getLlm().structured(req);
    return { ...res, keySource: 'platform' };
  }
  throw new LlmUnavailableError("The workspace's own Anthropic key cannot be used right now.", cause);
}

export interface ResolvedLlm {
  llm: LlmClient;
  source: KeySource;
}

/** The model client for this tenant: its own key when it has a working one, otherwise the platform's. */
export async function resolveLlm(tenantId: string): Promise<ResolvedLlm> {
  let entry = cache.get(tenantId);
  if (!entry || entry.at < Date.now() - CACHE_MS) {
    const row = await withTenant(tenantId, (tx) => tx.tenantLlmKey.findUnique({ where: { tenantId }, select: { secret: true, status: true, useBackupKey: true } }));
    let llm: LlmClient | null = null;
    if (row && row.status !== 'invalid') {
      try {
        llm = tenantClient(tenantId, createAnthropicLlm(makeClient(await open(row.secret, tenantId))), row.useBackupKey);
      } catch (err) {
        // Unreadable secret (master key changed or the row was tampered with): treat the key as unusable, say why in the log.
        logger.error({ err, tenantId }, 'could not open the tenant key');
        await markFailed(tenantId, 'The stored key could not be read. Please enter it again.');
      }
    }
    entry = { at: Date.now(), row, llm };
    cache.set(tenantId, entry);
  }
  const { row, llm } = entry;
  if (!row) return { llm: getLlm(), source: 'platform' };
  if (llm) return { llm, source: 'own' };
  // Key is marked invalid: backup if opted in, otherwise nothing is called and the chat goes to a person.
  if (row.useBackupKey) return { llm: getLlm(), source: 'platform' };
  return {
    source: 'own',
    llm: {
      async structured() {
        throw new LlmUnavailableError("The workspace's own Anthropic key needs attention.");
      },
    },
  };
}
