import { AsyncLocalStorage } from 'node:async_hooks';
import type { z } from 'zod/v4';
import { env } from '../config/env';
import { withTenant } from '../db/tenantContext';
import { logger } from '../lib/logger';
import type { KeySource, LlmClient, StructuredRequest, StructuredResult } from '../llm/types';
import { recordSpend } from './spend';
import { embeddingCost, llmCost } from './pricing';

export interface UsageItem {
  kind: 'llm' | 'embedding';
  purpose: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  estimated: boolean;
  /** Whose Anthropic key paid. Embeddings and anything unmarked are the platform's. */
  keySource?: KeySource;
}

/** Everything one chat turn spends, gathered as it happens and written once at the end. */
export interface Collector {
  items: UsageItem[];
  conversationId: string | null;
  messageId: string | null;
  /** A Playground conversation. */
  isTest: boolean;
}

const store = new AsyncLocalStorage<Collector>();

export const currentCollector = () => store.getStore();

/** Runs `fn` with a collector in scope, then writes whatever was collected, even if `fn` throws. */
export async function collectUsage<T>(tenantId: string, fn: (c: Collector) => Promise<T>): Promise<T> {
  const collector: Collector = { items: [], conversationId: null, messageId: null, isTest: false };
  try {
    return await store.run(collector, () => fn(collector));
  } finally {
    // Billing records must never turn a successful reply into an error, so a failure here is logged, not thrown.
    await flushUsage(tenantId, collector).catch((err) => logger.error({ err, tenantId }, 'could not record usage'));
  }
}

/** Writes and clears the collector's items. Safe to call more than once. */
export async function flushUsage(tenantId: string, c: Collector): Promise<void> {
  const items = c.items.splice(0);
  if (items.length === 0) return;
  await writeUsage(tenantId, items, { conversationId: c.conversationId, messageId: c.messageId, isTest: c.isTest });
}

/** Writes the ledger rows, then adds their cost to the tenant's running monthly total (which the budget checks read). */
export async function writeUsage(tenantId: string, items: UsageItem[], ctx: { conversationId: string | null; messageId: string | null; isTest: boolean }) {
  if (items.length === 0) return;
  await withTenant(tenantId, (tx) =>
    tx.llmUsage.createMany({
      data: items.map((i) => ({
        tenantId,
        conversationId: ctx.conversationId,
        messageId: ctx.messageId,
        kind: i.kind,
        purpose: i.purpose,
        model: i.model,
        inputTokens: i.inputTokens,
        outputTokens: i.outputTokens,
        costMicros: i.costMicros,
        estimated: i.estimated,
        isTest: ctx.isTest,
        keySource: i.keySource ?? 'platform',
      })),
    }),
  );
  // Our budget and spend only ever count what the platform pays; the tenant's own-key usage is kept in separate columns.
  const tally = (own: boolean) => {
    const rows = items.filter((i) => (i.keySource === 'own') === own);
    return { costMicros: rows.reduce((n, i) => n + i.costMicros, 0), inputTokens: rows.reduce((n, i) => n + i.inputTokens, 0), outputTokens: rows.reduce((n, i) => n + i.outputTokens, 0) };
  };
  await recordSpend(tenantId, { platform: tally(false), own: tally(true), isTest: ctx.isTest });
}

const CAPTURED = Symbol('usageCaptured');

/**
 * Wraps an LLM client so every call it makes is added to the current collector, with the model it was sent to and the
 * tokens the API reported. Nothing in the pipeline has to remember to count: a new call site is counted automatically.
 * Wrapping twice is harmless.
 */
export function captureUsage(llm: LlmClient): LlmClient {
  if ((llm as unknown as Record<symbol, boolean>)[CAPTURED]) return llm;
  const wrapped: LlmClient = {
    async structured<S extends z.ZodType>(req: StructuredRequest<S>): Promise<StructuredResult<z.infer<S>>> {
      const res = await llm.structured(req);
      const c = currentCollector();
      if (c) {
        const cost = llmCost(res.model || req.model, res.usage.inputTokens, res.usage.outputTokens, env.GENERATION_MODEL);
        c.items.push({
          kind: 'llm',
          purpose: req.purpose,
          model: res.model || req.model,
          inputTokens: res.usage.inputTokens,
          outputTokens: res.usage.outputTokens,
          costMicros: cost.micros,
          estimated: !cost.known,
          keySource: res.keySource ?? 'platform',
        });
      }
      return res;
    },
  };
  (wrapped as unknown as Record<symbol, boolean>)[CAPTURED] = true;
  return wrapped;
}

/**
 * Counts an embedding call. Providers do not report tokens, so they are estimated from the text (about four
 * characters each) and the row is marked as an estimate. Inside a chat turn it joins the turn's collector; anywhere
 * else (a document upload, a search in the panel) it is written straight away.
 */
export async function recordEmbeddingUsage(tenantId: string, opts: { purpose: 'query' | 'ingest'; model: string; texts: string[]; isTest?: boolean }) {
  const tokens = opts.texts.reduce((n, t) => n + Math.ceil(t.length / 4), 0);
  const cost = embeddingCost(opts.model, tokens);
  const item: UsageItem = { kind: 'embedding', purpose: opts.purpose, model: opts.model, inputTokens: tokens, outputTokens: 0, costMicros: cost.micros, estimated: true };
  const c = currentCollector();
  if (c) {
    c.items.push(item);
    return;
  }
  try {
    await writeUsage(tenantId, [item], { conversationId: null, messageId: null, isTest: opts.isTest ?? false });
  } catch (err) {
    logger.error({ err, tenantId }, 'could not record embedding usage');
  }
}
