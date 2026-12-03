import type { z } from 'zod/v4';
import type { Classification, Generation, Grounding, Rewrite, Summary } from '../../src/chat/schemas';
import type { LlmClient, LlmPurpose, StructuredRequest, StructuredResult } from '../../src/llm/types';

type Reply<T> = T | { refused: true } | { unparseable: true } | Error;

export interface FakeScript {
  classify?: (req: StructuredRequest<z.ZodType>, n: number) => Reply<Classification>;
  generate?: (req: StructuredRequest<z.ZodType>, n: number) => Reply<Generation>;
  ground?: (req: StructuredRequest<z.ZodType>, n: number) => Reply<Grounding>;
  rewrite?: (req: StructuredRequest<z.ZodType>, n: number) => Reply<Rewrite>;
  summarize?: (req: StructuredRequest<z.ZodType>, n: number) => Reply<Summary>;
}

/** A scripted stand-in for Claude. Records every request so tests can assert on prompts and call counts. */
export class FakeLlm implements LlmClient {
  readonly calls: StructuredRequest<z.ZodType>[] = [];
  private readonly counts: Record<LlmPurpose, number> = { classify: 0, generate: 0, ground: 0, rewrite: 0, summarize: 0 };

  constructor(private readonly script: FakeScript) {}

  count(purpose: LlmPurpose) {
    return this.calls.filter((c) => c.purpose === purpose).length;
  }

  async structured<S extends z.ZodType>(req: StructuredRequest<S>): Promise<StructuredResult<z.infer<S>>> {
    this.calls.push(req as unknown as StructuredRequest<z.ZodType>);
    const n = ++this.counts[req.purpose];
    const handler = this.script[req.purpose];
    if (!handler) throw new Error(`FakeLlm: no handler for "${req.purpose}" (call #${n})`);
    const out = handler(req as unknown as StructuredRequest<z.ZodType>, n);
    if (out instanceof Error) throw out;
    const base = { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 50 }, model: req.model };
    if (typeof out === 'object' && out !== null && 'refused' in out) return { ...base, parsed: null, refused: true, stopReason: 'refusal' };
    if (typeof out === 'object' && out !== null && 'unparseable' in out) return { ...base, parsed: null, refused: false, stopReason: 'parse_error' };
    return { ...base, parsed: out as z.infer<S>, refused: false };
  }
}

export const classification = (over: Partial<Classification> = {}): Classification => ({
  intent: 'in_scope',
  escalation_topic: null,
  category: 'technical',
  priority: 'normal',
  sentiment: 'neutral',
  summary: 'Customer asks a product question',
  ...over,
});

export const generation = (over: Partial<Generation> = {}): Generation => ({
  answerable: true,
  answer: 'Retry after the delay in the Retry-After header, using exponential backoff.',
  citations: [{ source: 'S1', quote: 'Use exponential backoff and retry after the delay given in the Retry-After header' }],
  confidence: 0.92,
  needs_human: false,
  escalation_reason: null,
  follow_up_question: null,
  ...over,
});

export const supported: Grounding = { supported: true, unsupported_claims: [] };
