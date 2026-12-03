import { env } from '../config/env';

/**
 * What each call costs. Prices are US dollars per million tokens, from Anthropic's published rates (checked 2026-11-18).
 * One dollar per million tokens is exactly one micro-dollar per token, so the price table doubles as a cost table:
 * micros = tokens x rate. Costs are stored in micro-dollars (1_000_000 = $1) as integers, never floats.
 *
 * Update this file when prices change. Rows already written keep the price they were written with.
 */
interface ModelPrice {
  input: number;
  output: number;
  /** Some models charge more once a single prompt passes a size. */
  longPrompt?: { aboveTokens: number; input: number; output: number };
}

const LLM_PRICES: Record<string, ModelPrice> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, longPrompt: { aboveTokens: 100_000, input: 0.5, output: 2.5 } },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
  'claude-fable-5-2': { input: 8, output: 40 },
  'claude-haiku-4-5': { input: 1, output: 5 },
  'claude-sonnet-4-6': { input: 3, output: 15 },
};

/** Embedding rates per million input tokens. Providers do not report token counts, so these costs are always estimates. */
const EMBEDDING_PRICES: Record<string, number> = {
  'gemini-embedding-001': 0.15,
  'voyage-3.5': 0.06,
  'text-embedding-3-large': 0.13,
  'text-embedding-3-small': 0.02,
  'local-hash': 0,
};

/** `claude-haiku-5-5-20261001` and `claude-haiku-5-5` are the same model. */
export const baseModelId = (model: string) => model.replace(/-\d{8}$/, '');

export interface Cost {
  micros: number;
  /** False when the model has no row above: we charged the generation model's rate instead, so treat it as an estimate. */
  known: boolean;
}

export function llmCost(model: string, inputTokens: number, outputTokens: number, fallbackModel?: string): Cost {
  const id = baseModelId(model);
  const exact = LLM_PRICES[id];
  const price = exact ?? (fallbackModel ? LLM_PRICES[baseModelId(fallbackModel)] : undefined) ?? LLM_PRICES['claude-sonnet-5-5']!;
  const long = price.longPrompt && inputTokens > price.longPrompt.aboveTokens ? price.longPrompt : undefined;
  const inRate = long?.input ?? price.input;
  const outRate = long?.output ?? price.output;
  return { micros: Math.round(inputTokens * inRate + outputTokens * outRate), known: Boolean(exact) };
}

export function embeddingCost(model: string, tokens: number): Cost {
  // A self-hosted model has no per-token price: never charge it the generic fallback rate.
  const rate = EMBEDDING_PRICES[model] ?? (env.EMBEDDING_PROVIDER === 'openai-compatible' ? 0 : undefined);
  return { micros: Math.round(tokens * (rate ?? 0.15)), known: rate !== undefined };
}

export const microsToUsd = (micros: number) => micros / 1_000_000;
export const usdToMicros = (usd: number) => Math.round(usd * 1_000_000);
