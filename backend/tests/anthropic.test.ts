import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v4';
import { createAnthropicLlm } from '../src/llm/anthropic';
import { LlmUnavailableError } from '../src/llm/types';

const schema = z.object({ ok: z.boolean() });
const req = {
  purpose: 'classify' as const,
  model: 'claude-haiku-5-5',
  system: 'sys',
  messages: [{ role: 'user' as const, content: 'hi' }],
  schema,
  maxTokens: 1234,
  effort: 'low' as const,
};
const clientWith = (parse: unknown) => ({ messages: { parse } }) as unknown as Pick<Anthropic, 'messages'>;

describe('createAnthropicLlm (mocked SDK)', () => {
  it('sends a schema-constrained request with effort, and no sampling params or forced tool choice', async () => {
    const parse = vi.fn().mockResolvedValue({ parsed_output: { ok: true }, stop_reason: 'end_turn', usage: { input_tokens: 11, output_tokens: 7 }, model: 'claude-haiku-5-5' });
    const out = await createAnthropicLlm(clientWith(parse)).structured(req);

    const args = parse.mock.calls[0]![0];
    expect(args).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 1234, system: 'sys', messages: req.messages });
    expect(args.output_config.effort).toBe('low');
    expect(args.output_config.format.type).toBe('json_schema');
    for (const forbidden of ['temperature', 'top_p', 'top_k', 'tool_choice', 'thinking']) expect(args).not.toHaveProperty(forbidden);

    expect(out).toEqual({ parsed: { ok: true }, refused: false, stopReason: 'end_turn', usage: { inputTokens: 11, outputTokens: 7 }, model: 'claude-haiku-5-5' });
  });

  it('reports a refusal stop reason as data, not an error', async () => {
    const parse = vi.fn().mockResolvedValue({ parsed_output: null, stop_reason: 'refusal', usage: { input_tokens: 5, output_tokens: 0 }, model: 'm' });
    const out = await createAnthropicLlm(clientWith(parse)).structured(req);
    expect(out.refused).toBe(true);
    expect(out.parsed).toBeNull();
  });

  it('turns API failures into LlmUnavailableError so the pipeline can escalate', async () => {
    const apiErr = Anthropic.APIError.generate(529, { error: { type: 'overloaded_error', message: 'Overloaded' } }, 'Overloaded', new Headers());
    const parse = vi.fn().mockRejectedValue(apiErr);
    await expect(createAnthropicLlm(clientWith(parse)).structured(req)).rejects.toBeInstanceOf(LlmUnavailableError);
  });

  it('returns an unparseable result (not a crash) when the output fails validation', async () => {
    const parse = vi.fn().mockRejectedValue(new SyntaxError('Unexpected end of JSON input'));
    const out = await createAnthropicLlm(clientWith(parse)).structured(req);
    expect(out).toMatchObject({ parsed: null, refused: false, stopReason: 'parse_error' });
  });
});
