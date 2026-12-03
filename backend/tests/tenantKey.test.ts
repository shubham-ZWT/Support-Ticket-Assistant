import Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v4';
import { prisma } from '../src/db/prisma';
import { withTenant } from '../src/db/tenantContext';
import { getKeyStatus, __setClientFactory, removeKey, resolveLlm, saveKey, setBackup, testKey } from '../src/llm/tenantKey';
import { LlmUnavailableError } from '../src/llm/types';
import { open, seal } from '../src/secrets/vault';
import { getBudgetStatus, setBudget } from '../src/usage/budget';
import { writeUsage } from '../src/usage/collector';
import { createTenant } from '../src/tenants/tenant.service';

// The platform's own client is faked, so the tests never touch the network or need a platform key.
const platformCalls = vi.fn();
vi.mock('../src/llm/anthropic', async (orig) => ({
  ...(await orig<typeof import('../src/llm/anthropic')>()),
  getLlm: () => ({
    async structured(req: { model: string }) {
      platformCalls();
      return { parsed: { a: 'platform' }, refused: false, stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 }, model: req.model };
    },
  }),
}));

const cfg = { tone: 'friendly', instructions: '', language: 'en', alwaysEscalate: [], coverageThreshold: 0.35, confidenceThreshold: 0.7, fallbackMessage: 'fallback' };
const KEY = 'sk-ant-api03-TESTKEYTESTKEYTESTKEY-abcd';
const schema = z.object({ a: z.string() });
const request = { purpose: 'classify' as const, model: 'claude-haiku-5-5', system: 's', messages: [{ role: 'user' as const, content: 'hi' }], schema, maxTokens: 10 };

const authError = () => Anthropic.APIError.generate(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 'invalid x-api-key', new Headers());
const overloaded = () => Anthropic.APIError.generate(529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, 'Overloaded', new Headers());

/** What a tenant's Anthropic account does: `behaviour` decides, per call, whether it answers or throws. */
let behaviour: 'ok' | 'rejected' | 'overloaded' = 'ok';
const tenantCalls = vi.fn();
const fakeAnthropic = () => ({
  messages: {
    create: async () => {
      if (behaviour === 'rejected') throw authError();
      return {};
    },
    parse: async (p: { model: string }) => {
      tenantCalls();
      if (behaviour === 'rejected') throw authError();
      if (behaviour === 'overloaded') throw overloaded();
      return { parsed_output: { a: 'own' }, stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20 }, model: p.model };
    },
  },
}) as unknown as Pick<Anthropic, 'messages'>;

const suffix = Date.now().toString(36);
const created: string[] = [];
async function newTenant(name: string) {
  const id = (await createTenant({ name, slug: `key-${name}-${suffix}`, config: cfg })).tenant.id;
  created.push(id);
  return id;
}

beforeAll(() => __setClientFactory(fakeAnthropic));
beforeEach(() => {
  behaviour = 'ok';
  platformCalls.mockClear();
  tenantCalls.mockClear();
});
afterAll(async () => {
  __setClientFactory(null);
  await prisma.tenant.deleteMany({ where: { id: { in: created } } });
  await prisma.$disconnect();
});

describe('vault', () => {
  it('round-trips, and the sealed value does not contain the secret', async () => {
    const sealed = await seal(KEY, 'tenant-a');
    expect(sealed.startsWith('v1.env.')).toBe(true);
    expect(sealed).not.toContain(KEY);
    expect(sealed).not.toContain(KEY.slice(-8));
    expect(await open(sealed, 'tenant-a')).toBe(KEY);
  });

  it('is different every time (fresh IV)', async () => {
    expect(await seal(KEY, 'tenant-a')).not.toBe(await seal(KEY, 'tenant-a'));
  });

  it('refuses to open a value for another tenant, or one that was altered', async () => {
    const sealed = await seal(KEY, 'tenant-a');
    await expect(open(sealed, 'tenant-b')).rejects.toThrow();
    const parts = sealed.split('.');
    parts[4] = Buffer.from('tampered-bytes-tampered').toString('base64url');
    await expect(open(parts.join('.'), 'tenant-a')).rejects.toThrow();
  });
});

describe('storing the key', () => {
  it('stores it encrypted, shows only the last four characters, and never returns it', async () => {
    const id = await newTenant('store');
    const status = await saveKey(id, KEY, null);
    expect(status).toMatchObject({ configured: true, status: 'valid', masked: 'sk-ant-…abcd', useBackupKey: false });
    expect(JSON.stringify(status)).not.toContain(KEY);
    expect(JSON.stringify(await getKeyStatus(id))).not.toContain(KEY);

    const row = await withTenant(id, (tx) => tx.$queryRaw<{ secret: string }[]>`SELECT secret FROM tenant_llm_keys WHERE tenant_id = ${id}::uuid`);
    expect(row[0]!.secret).not.toContain(KEY);
    expect(await open(row[0]!.secret, id)).toBe(KEY);
  });

  it('does not store a key Anthropic rejects, or one with the wrong shape', async () => {
    const id = await newTenant('reject');
    behaviour = 'rejected';
    await expect(saveKey(id, KEY, null)).rejects.toThrow(/rejected/i);
    await expect(saveKey(id, 'not-a-key', null)).rejects.toThrow(/does not look like/);
    expect((await getKeyStatus(id)).configured).toBe(false);
  });

  it('can be removed, and the backup switch needs a key first', async () => {
    const id = await newTenant('remove');
    await expect(setBackup(id, true)).rejects.toThrow(/Add your own API key/);
    await saveKey(id, KEY, null);
    expect((await setBackup(id, true)).useBackupKey).toBe(true);
    await removeKey(id);
    expect((await getKeyStatus(id)).configured).toBe(false);
  });
});

describe('which key serves a request', () => {
  it('uses the platform key when the tenant has none', async () => {
    const id = await newTenant('plain');
    const { llm, source } = await resolveLlm(id);
    expect(source).toBe('platform');
    expect((await llm.structured(request)).keySource).toBeUndefined();
    expect(platformCalls).toHaveBeenCalledTimes(1);
  });

  it('uses the tenant key when it has a working one, and marks the call as theirs', async () => {
    const id = await newTenant('own');
    await saveKey(id, KEY, null);
    const { llm, source } = await resolveLlm(id);
    expect(source).toBe('own');
    const res = await llm.structured(request);
    expect(res.keySource).toBe('own');
    expect(res.parsed).toEqual({ a: 'own' });
    expect(platformCalls).not.toHaveBeenCalled();
  });

  it('a rejected key is marked invalid and NOT silently replaced by ours; later calls do not even try', async () => {
    const id = await newTenant('fail');
    await saveKey(id, KEY, null);
    behaviour = 'rejected';
    const { llm } = await resolveLlm(id);
    await expect(llm.structured(request)).rejects.toBeInstanceOf(LlmUnavailableError);
    expect(platformCalls).not.toHaveBeenCalled();
    expect((await getKeyStatus(id)).status).toBe('invalid');

    tenantCalls.mockClear();
    const again = await resolveLlm(id);
    expect(again.source).toBe('own');
    await expect(again.llm.structured(request)).rejects.toBeInstanceOf(LlmUnavailableError);
    expect(tenantCalls).not.toHaveBeenCalled();
    expect(platformCalls).not.toHaveBeenCalled();
  });

  it('a passing outage does not invalidate the key', async () => {
    const id = await newTenant('blip');
    await saveKey(id, KEY, null);
    behaviour = 'overloaded';
    const { llm } = await resolveLlm(id);
    await expect(llm.structured(request)).rejects.toBeInstanceOf(LlmUnavailableError);
    expect((await getKeyStatus(id)).status).toBe('valid');
  });

  it('with the backup switch on, a rejected key falls back to ours and the call is counted as the platform\'s', async () => {
    const id = await newTenant('backup');
    await saveKey(id, KEY, null);
    await setBackup(id, true);
    behaviour = 'rejected';
    const { llm } = await resolveLlm(id);
    const res = await llm.structured(request);
    expect(res.keySource).toBe('platform');
    expect(res.parsed).toEqual({ a: 'platform' });
    expect((await getKeyStatus(id)).status).toBe('invalid');
    // From now on the platform key serves it directly.
    expect((await resolveLlm(id)).source).toBe('platform');
  });

  it('re-testing after the problem is fixed makes the key valid again', async () => {
    const id = await newTenant('retest');
    await saveKey(id, KEY, null);
    behaviour = 'rejected';
    await expect((await resolveLlm(id)).llm.structured(request)).rejects.toBeInstanceOf(LlmUnavailableError);
    expect((await getKeyStatus(id)).status).toBe('invalid');

    behaviour = 'ok';
    expect((await testKey(id)).status).toBe('valid');
    expect((await resolveLlm(id)).source).toBe('own');
  });
});

describe('usage and budgets', () => {
  const item = (keySource: 'own' | 'platform', costMicros: number) => ({
    kind: 'llm' as const, purpose: 'generate', model: 'claude-sonnet-4-6', inputTokens: 1000, outputTokens: 200, costMicros, estimated: false, keySource,
  });

  it('keeps own-key usage out of the platform spend and the budget', async () => {
    const id = await newTenant('spend');
    await setBudget(id, { monthlyUsd: 1 });
    await writeUsage(id, [item('platform', 100_000), item('own', 5_000_000)], { conversationId: null, messageId: null, isTest: false });

    const status = await getBudgetStatus(id);
    expect(status.spentMicros).toBe(100_000); // the own-key $5 does not count against the $1 budget
    expect(status.state).toBe('ok');

    const [row] = await prisma.$queryRaw<{ own_cost_micros: bigint; own_input_tokens: bigint }[]>`SELECT own_cost_micros, own_input_tokens FROM tenant_spend_monthly WHERE tenant_id = ${id}::uuid`;
    expect(Number(row!.own_cost_micros)).toBe(5_000_000);
    expect(Number(row!.own_input_tokens)).toBe(1000);

    const ledger = await withTenant(id, (tx) => tx.$queryRaw<{ key_source: string; n: bigint }[]>`SELECT key_source, count(*) AS n FROM llm_usage WHERE tenant_id = ${id}::uuid GROUP BY 1 ORDER BY 1`);
    expect(ledger.map((r) => [r.key_source, Number(r.n)])).toEqual([['own', 1], ['platform', 1]]);
  });
});
