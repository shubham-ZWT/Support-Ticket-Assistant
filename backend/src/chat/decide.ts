import type { Classification, Generation } from './schemas';

export type EscalationReason =
  | 'sensitive_topic' // matches an always-escalate topic
  | 'customer_requested_human'
  | 'no_kb_coverage' // retrieval found nothing relevant (coverage gate)
  | 'kb_does_not_answer' // retrieval found related text but the model says it does not answer the question
  | 'failed_grounding' // answer did not pass the citation/grounding checks
  | 'low_confidence'
  | 'model_requested_human'
  | 'model_refusal'
  | 'llm_unavailable'
  | 'retrieval_unavailable'
  | 'budget_exhausted'; // the tenant's monthly AI budget is used up: a person answers

export type DeclineReason = 'out_of_scope' | 'abuse' | 'injection';

export type PreDecision =
  | { kind: 'continue' }
  | { kind: 'smalltalk' }
  | { kind: 'decline'; reason: DeclineReason }
  | { kind: 'escalate'; reason: EscalationReason };

/**
 * Decision 1, from the classifier. Safety topics outrank everything else, so a message that is both
 * "needs a human" and "out of scope" still reaches a person.
 */
export function decideFromClassification(c: Classification): PreDecision {
  if (c.escalation_topic) return { kind: 'escalate', reason: 'sensitive_topic' };
  switch (c.intent) {
    case 'needs_human': return { kind: 'escalate', reason: 'customer_requested_human' };
    case 'abuse': return { kind: 'decline', reason: 'abuse' };
    case 'injection': return { kind: 'decline', reason: 'injection' };
    case 'out_of_scope': return { kind: 'decline', reason: 'out_of_scope' };
    case 'smalltalk': return { kind: 'smalltalk' };
    default: return { kind: 'continue' };
  }
}

export type PostDecision =
  | { kind: 'answer' }
  | { kind: 'clarify' }
  | { kind: 'escalate'; reason: EscalationReason };

export interface PostGenerationInput {
  /** Null when the model refused or its output could not be parsed. */
  gen: Generation | null;
  refused: boolean;
  /** Deterministic output checks and grounding judge both passed (only meaningful when answerable). */
  checksPassed: boolean;
  confidenceThreshold: number;
}

/** Decision 2, after generation and the output guardrails. Order matters: the safest outcome wins. */
export function decideAfterGeneration({ gen, refused, checksPassed, confidenceThreshold }: PostGenerationInput): PostDecision {
  if (refused) return { kind: 'escalate', reason: 'model_refusal' };
  if (!gen) return { kind: 'escalate', reason: 'failed_grounding' }; // unparseable output is never sent
  if (!gen.answerable) {
    return gen.follow_up_question?.trim() ? { kind: 'clarify' } : { kind: 'escalate', reason: 'kb_does_not_answer' };
  }
  if (!checksPassed) return { kind: 'escalate', reason: 'failed_grounding' };
  if (gen.needs_human) return { kind: 'escalate', reason: 'model_requested_human' };
  const confidence = Number.isFinite(gen.confidence) ? Math.min(1, Math.max(0, gen.confidence)) : 0;
  if (confidence < confidenceThreshold) return { kind: 'escalate', reason: 'low_confidence' };
  return { kind: 'answer' };
}
