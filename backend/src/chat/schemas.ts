// Zod v4 is required by the Anthropic SDK's schema helper (shipped inside zod@3.25 under "zod/v4").
import { z } from 'zod/v4';

/** Step 1: cheap model. Decides whether to proceed, and produces the triage a human agent would want. */
export const classificationSchema = z.object({
  intent: z.enum(['in_scope', 'smalltalk', 'out_of_scope', 'abuse', 'injection', 'needs_human']),
  escalation_topic: z
    .string()
    .nullable()
    .describe('The exact text of the matching always-escalate topic, or null if none applies'),
  category: z.string().describe('Short lowercase label such as billing, shipping, account, technical, other'),
  priority: z.enum(['low', 'normal', 'high', 'urgent']),
  sentiment: z.enum(['negative', 'neutral', 'positive']),
  summary: z.string().describe('One line, at most 25 words, written for a support agent'),
});
export type Classification = z.infer<typeof classificationSchema>;

/** Step 2: the grounded answer. Sources are referred to by short ids (S1, S2...), never by database ids. */
export const generationSchema = z.object({
  answerable: z.boolean().describe('True only if the sources contain what is needed to answer'),
  answer: z.string().describe('The reply to the customer; empty string when answerable is false'),
  citations: z.array(
    z.object({
      source: z.string().describe('Source id such as S1'),
      quote: z.string().describe('Verbatim excerpt (at most 25 words) from that source supporting the answer'),
    }),
  ),
  confidence: z.number().describe('Probability from 0 to 1 that the answer is fully correct and complete per the sources'),
  needs_human: z.boolean().describe('True if the customer needs something the sources cannot resolve'),
  escalation_reason: z.string().nullable(),
  follow_up_question: z.string().nullable().describe('One short clarifying question when the request is ambiguous'),
});
export type Generation = z.infer<typeof generationSchema>;

/** Multi-turn: turns a follow-up ("and for digital items?") into a question that can be searched on its own. */
export const rewriteSchema = z.object({
  standalone_query: z.string().describe('The customer\'s latest request as one self-contained search query'),
});
export type Rewrite = z.infer<typeof rewriteSchema>;

/** Used for the rolling memory summary and for the summary handed to a human agent. */
export const summarySchema = z.object({
  summary: z.string(),
});
export type Summary = z.infer<typeof summarySchema>;

/** Step 3: second-pass fact check of the answer against only the text it cites. */
export const groundingSchema = z.object({
  supported: z.boolean().describe('True only if every factual claim in the answer is supported by the excerpts'),
  unsupported_claims: z.array(z.string()),
});
export type Grounding = z.infer<typeof groundingSchema>;
