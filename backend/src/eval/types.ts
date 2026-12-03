import { z } from 'zod';

/** A retrieved chunk counts as a hit when EVERY provided field matches (case-insensitive substring). */
export const expectation = z
  .object({
    document: z.string().optional(), // matches document title or filename
    heading: z.string().optional(), // matches the heading path
    textContains: z.string().optional(), // matches the chunk text
  })
  .refine((e) => e.document || e.heading || e.textContains, 'expect needs at least one field');

export const evalCase = z.object({
  id: z.string().optional(),
  question: z.string().min(1),
  /** false = the KB has no answer; the coverage gate should refuse. */
  answerable: z.boolean().default(true),
  /** Required for answerable cases: where the answer lives. */
  expect: expectation.optional(),
});

export const evalDataset = z.object({ cases: z.array(evalCase).min(1) });

export type Expectation = z.infer<typeof expectation>;
export type EvalCase = z.infer<typeof evalCase>;
export type EvalDataset = z.infer<typeof evalDataset>;
