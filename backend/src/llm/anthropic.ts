import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod/v4';
import { env } from '../config/env';
import { LlmUnavailableError, type LlmClient, type StructuredRequest, type StructuredResult } from './types';

/**
 * Claude via the official SDK, using structured outputs: the API constrains the response to the
 * schema, and `messages.parse` validates it again.
 *
 * Notes on current-model behaviour that shape these calls:
 *  - No `temperature`/`top_p`: non-default sampling values are rejected on the 5.x models.
 *  - No forced `tool_choice`: structured outputs are the supported way to get JSON back.
 *  - Thinking is left at the model default (adaptive); depth is controlled with `effort`.
 *    Thinking tokens count against `max_tokens`, so callers leave generous headroom.
 *  - A `refusal` stop reason is a normal 200 response, handled as data rather than an error.
 */
export function createAnthropicLlm(client: Pick<Anthropic, 'messages'>): LlmClient {
  return {
    async structured<S extends z.ZodType>(req: StructuredRequest<S>): Promise<StructuredResult<z.infer<S>>> {
      try {
        const res = await client.messages.parse({
          model: req.model,
          max_tokens: req.maxTokens,
          system: req.system,
          messages: req.messages,
          output_config: {
            format: zodOutputFormat(req.schema),
            ...(req.effort ? { effort: req.effort } : {}),
          },
        });
        return {
          parsed: (res.parsed_output as z.infer<S> | null) ?? null,
          refused: res.stop_reason === 'refusal',
          stopReason: res.stop_reason,
          usage: { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens },
          model: res.model,
        };
      } catch (err) {
        // Network/auth/rate-limit/overload (after the SDK's own retries) -> the pipeline escalates to a human.
        if (err instanceof Anthropic.APIError) {
          throw new LlmUnavailableError(`Anthropic API error ${err.status ?? ''}: ${err.message}`, err);
        }
        if (err instanceof Anthropic.APIConnectionError) throw new LlmUnavailableError(err.message, err);
        // Anything else is a schema/parse failure on an otherwise successful call (e.g. truncated output).
        return {
          parsed: null,
          refused: false,
          stopReason: 'parse_error',
          usage: { inputTokens: 0, outputTokens: 0 },
          model: req.model,
        };
      }
    },
  };
}

let cached: LlmClient | undefined;

export function getLlm(): LlmClient {
  if (cached) return cached;
  if (!env.ANTHROPIC_API_KEY) throw new LlmUnavailableError('ANTHROPIC_API_KEY is not set');
  cached = createAnthropicLlm(new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }));
  return cached;
}
