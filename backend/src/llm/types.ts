import type { z } from 'zod/v4';

export type Effort = 'low' | 'medium' | 'high';
export type LlmPurpose = 'classify' | 'generate' | 'ground' | 'rewrite' | 'summarize';

export interface StructuredRequest<S extends z.ZodType> {
  /** What the call is for: used for routing in tests and for telemetry. */
  purpose: LlmPurpose;
  model: string;
  system: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
  /** Output is constrained to this schema by the API and validated again on parse. */
  schema: S;
  maxTokens: number;
  effort?: Effort;
}

export interface StructuredResult<T> {
  /** Null when the model refused or the output could not be parsed. */
  parsed: T | null;
  refused: boolean;
  stopReason: string | null;
  usage: { inputTokens: number; outputTokens: number };
  model: string;
  /** Whose key paid for the call. Set by the tenant-aware client; anything else is the platform's. */
  keySource?: KeySource;
}

export type KeySource = 'platform' | 'own';

/** The only surface the chat pipeline needs from an LLM. Tests inject a fake. */
export interface LlmClient {
  structured<S extends z.ZodType>(req: StructuredRequest<S>): Promise<StructuredResult<z.infer<S>>>;
}

/** Thrown when the LLM cannot be reached or is not configured. The pipeline fails safe to a human. */
export class LlmUnavailableError extends Error {
  constructor(message: string, override readonly cause?: unknown) {
    super(message);
    this.name = 'LlmUnavailableError';
  }
}
