import { env } from '../config/env';
import { withTenant } from '../db/tenantContext';
import { maskPii, sanitizeInput } from '../guardrails/inputRules';
import { checkOutput, type OutputCheck, type VerifiedCitation } from '../guardrails/outputChecks';
import { escalationTopics } from '../guardrails/topics';
import { logger } from '../lib/logger';
import { resolveLlm } from '../llm/tenantKey';
import { isBudgetExhausted } from '../usage/budget';
import { captureUsage } from '../usage/collector';
import { LlmUnavailableError, type LlmClient } from '../llm/types';
import { recencyNote } from '../retrieval/recency';
import { retrieve } from '../retrieval/retrieve';
import type { RetrievalResult } from '../retrieval/types';
import { DEFAULT_FALLBACK_MESSAGE } from '../tenants/config.schema';
import { getCurrentConfig, getTenant } from '../tenants/tenant.service';
import { decideAfterGeneration, decideFromClassification, type DeclineReason, type EscalationReason } from './decide';
import { EMPTY_HISTORY, hasHistory, toApiMessages, type History } from './history';
import { NO_LINKS, pickSources, pickSuggestions, type Links } from './links';
import {
  classifierSystem,
  classifierUser,
  generationSystem,
  generationUser,
  groundingSystem,
  groundingUser,
  rewriterSystem,
  rewriterUser,
  sourceHeader,
  toSources,
  type PromptTenant,
  type Source,
} from './prompts';
import {
  classificationSchema,
  generationSchema,
  groundingSchema,
  rewriteSchema,
  type Classification,
  type Generation,
} from './schemas';

/** `handoff` is produced by the conversation layer: the chat is already with a human, so the bot stays quiet. */
export type ChatAction = 'answer' | 'clarify' | 'escalate' | 'decline' | 'smalltalk' | 'rejected' | 'handoff';

/** What retrieval did for this turn: small enough to store with every message. */
export interface RetrievalLog {
  /** The query actually searched (the rewritten, self-contained one on follow-up turns). */
  query: string;
  coverage: RetrievalResult['coverage'];
  embeddingModel: string;
  chunks: { id: string; section: string; similarity: number | null; vectorRank: number | null; keywordRank: number | null }[];
}

export interface Triage {
  category: string;
  priority: string;
  sentiment: string;
  summary: string;
}

export interface Escalation {
  reason: EscalationReason;
  triage: Triage | null;
  /** Agent-assist: the draft the assistant would have sent, so a person can edit and send it. Never shown to the customer. */
  draft: string | null;
  draftCitations: VerifiedCitation[];
  /** Why the draft was held back, in plain words. */
  details: string[];
  /** Hand-off note for the agent covering the whole conversation (set by the conversation layer). */
  conversationSummary?: string;
}

export interface ChatResult {
  action: ChatAction;
  /** What to show the customer. */
  reply: string;
  citations: VerifiedCitation[];
  /** Pages to link under the reply: the ones the answer is built from, and other pages worth reading. Empty for uploaded files. */
  links: Links;
  confidence: number | null;
  escalation: Escalation | null;
  guardrails: {
    inputFlags: string[];
    intent: Classification['intent'] | null;
    generationAttempts: number;
    outputProblems: string[];
    groundingChecked: boolean;
  };
  usage: { inputTokens: number; outputTokens: number; llmCalls: number };
  timings: { totalMs: number; classifyMs?: number; rewriteMs?: number; retrieveMs?: number; generateMs?: number };
  configVersion: number;
  /** The query that was searched; differs from the message on follow-up turns. Null if retrieval never started. */
  retrievalQuery: string | null;
  /** Null when retrieval did not run or failed. */
  retrieval: RetrievalLog | null;
  /** Included for admin/debug callers only. */
  debug?: {
    retrieval: RetrievalLog;
    generation: Generation | null;
  };
}

export interface AnswerOptions {
  /** Inject a different LLM (tests). Defaults to Claude via the Anthropic SDK. */
  llm?: LlmClient;
  includeDebug?: boolean;
  /** Earlier turns of this conversation. Omitted for a first message. */
  history?: History;
}

const MAX_GENERATION_RETRIES = 1;

const DECLINE_REPLIES: Record<DeclineReason, (name: string) => string> = {
  out_of_scope: (n) => `I can only help with questions about ${n}. What can I help you with today?`,
  injection: (n) => `I can only help with questions about ${n}. What can I help you with today?`,
  abuse: () => "I'm happy to help, but I can only continue if we keep the conversation respectful. What do you need help with?",
};

/** Outages are not "the docs don't cover this": say what happened, still hand over to a person. */
const OUTAGE_REPLY = "I'm having a technical problem at the moment, so I'm passing you to our team to help.";
/**
 * A legal threat or an account compromise is not "missing documentation": say plainly that a person will take it.
 * Used only while the tenant still has the platform's default hand-off message; a message the tenant wrote stays theirs.
 */
const SENSITIVE_REPLY = "This needs a person's attention, so I've passed it to our team. They will follow up with you as soon as possible.";
const isOutage = (r: EscalationReason) => r === 'llm_unavailable' || r === 'retrieval_unavailable';

const triageOf = (c: Classification | null): Triage | null =>
  c ? { category: c.category, priority: c.priority, sentiment: c.sentiment, summary: c.summary } : null;

export async function answerQuestion(tenantId: string, rawMessage: string, options: AnswerOptions = {}): Promise<ChatResult> {
  const t0 = Date.now();
  const tenant = await getTenant(tenantId);
  const config = await getCurrentConfig(tenantId);
  const prompt: PromptTenant = { name: tenant.name, tone: config.tone, instructions: config.instructions, language: config.language };
  const usage = { inputTokens: 0, outputTokens: 0, llmCalls: 0 };
  const timings: ChatResult['timings'] = { totalMs: 0 };

  const base = {
    citations: [] as VerifiedCitation[],
    links: NO_LINKS,
    confidence: null as number | null,
    escalation: null as Escalation | null,
    retrieval: null as RetrievalLog | null,
    retrievalQuery: null as string | null,
    configVersion: config.version,
    guardrails: { inputFlags: [] as string[], intent: null as Classification['intent'] | null, generationAttempts: 0, outputProblems: [] as string[], groundingChecked: false },
  };
  const finish = (action: ChatAction, reply: string, extra: Partial<ChatResult> = {}): ChatResult => {
    timings.totalMs = Date.now() - t0;
    const result = { ...base, action, reply, usage, timings, ...extra, guardrails: { ...base.guardrails, ...extra.guardrails } };
    // One line per turn with where the time went. No message or reply text: the platform never stores it.
    logger.info(
      {
        event: 'chat_turn',
        tenantId,
        action,
        escalationReason: result.escalation?.reason ?? null,
        intent: result.guardrails.intent,
        confidence: result.confidence,
        timings,
        llmCalls: usage.llmCalls,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        retrievedChunks: result.retrieval?.chunks.length ?? null,
        topSimilarity: result.retrieval?.coverage.topSimilarity === null || result.retrieval === null ? null : Number(result.retrieval.coverage.topSimilarity.toFixed(3)),
        covered: result.retrieval?.coverage.covered ?? null,
        generationAttempts: result.guardrails.generationAttempts,
        citations: result.citations.length,
        sourceLinks: result.links.sources.length,
        suggestedLinks: result.links.suggestions.length,
        outputProblems: result.guardrails.outputProblems.length,
      },
      `chat turn ${action} in ${timings.totalMs}ms (classify ${timings.classifyMs ?? '-'}, retrieve ${timings.retrieveMs ?? '-'}, generate ${timings.generateMs ?? '-'})`,
    );
    return result;
  };
  const escalate = (reason: EscalationReason, triage: Triage | null, extra: Partial<Escalation> = {}, resultExtra: Partial<ChatResult> = {}) =>
    finish('escalate', isOutage(reason) ? OUTAGE_REPLY : reason === 'sensitive_topic' && config.fallbackMessage === DEFAULT_FALLBACK_MESSAGE ? SENSITIVE_REPLY : config.fallbackMessage, {
      escalation: { reason, triage, draft: null, draftCitations: [], details: [], ...extra },
      ...resultExtra,
    });

  // ---- Input guardrails, layer 1: deterministic ----------------------------------------------
  const input = sanitizeInput(rawMessage);
  if (!input.ok) return finish('rejected', input.message);
  const message = input.text;
  base.guardrails.inputFlags = input.flags;

  // Whose key serves this tenant: its own (billed to it by Anthropic) or the platform's.
  let resolved: Awaited<ReturnType<typeof resolveLlm>> | undefined;
  let resolveError: unknown;
  try {
    resolved = options.llm ? { llm: options.llm, source: 'platform' } : await resolveLlm(tenantId);
  } catch (e) {
    resolveError = e;
  }

  // ---- Budget: once the tenant's monthly allowance is used up, nothing the platform pays for runs. A person answers
  // instead. (A tenant on its own key spends its own money, so our budget does not apply to it.) ----
  if ((!resolved || resolved.source === 'platform') && (await isBudgetExhausted(tenantId))) {
    return escalate('budget_exhausted', null, { details: ['The monthly AI budget for this workspace has been reached'] });
  }

  // ---- Classify and retrieve in parallel (retrieval is wasted only when the message is declined) ----
  if (!resolved) {
    logger.error({ err: resolveError }, 'LLM not available');
    return escalate('llm_unavailable', null);
  }
  // Every call made through this client is counted (tokens and cost) against the tenant.
  const llm: LlmClient = captureUsage(resolved.llm);

  const history = options.history ?? EMPTY_HISTORY;
  const topics = escalationTopics(config.alwaysEscalate);
  const tClassify = Date.now();

  // Follow-ups ("and for digital items?") cannot be searched as written. Rewrite them into a standalone
  // query first; the rewrite is skipped entirely on a first message. If the rewrite fails we search with
  // the original text rather than failing the whole turn.
  const searchTask = async () => {
    let query = message;
    if (hasHistory(history)) {
      const tRewrite = Date.now();
      try {
        const rw = await llm.structured({
          purpose: 'rewrite',
          model: env.CLASSIFIER_MODEL,
          system: rewriterSystem,
          messages: [{ role: 'user', content: rewriterUser(message, history.summary, history.turns) }],
          schema: rewriteSchema,
          maxTokens: 1000,
          effort: 'low',
        });
        usage.llmCalls++;
        usage.inputTokens += rw.usage.inputTokens;
        usage.outputTokens += rw.usage.outputTokens;
        const rewritten = rw.parsed?.standalone_query?.replace(/\s+/g, ' ').trim();
        if (rewritten) query = rewritten.slice(0, 500);
      } catch (e) {
        logger.warn({ err: e }, 'query rewrite failed; using the original message');
      }
      timings.rewriteMs = Date.now() - tRewrite;
    }
    base.retrievalQuery = query;
    const tRetrieve = Date.now();
    try {
      return await retrieve(tenantId, query, { coverageThreshold: config.coverageThreshold });
    } finally {
      timings.retrieveMs = Date.now() - tRetrieve;
    }
  };

  const [classifyRes, retrieveRes] = await Promise.allSettled([
    llm
      .structured({
        purpose: 'classify',
        model: env.CLASSIFIER_MODEL,
        system: classifierSystem(prompt, topics),
        messages: [{ role: 'user', content: classifierUser(message, history.turns) }],
        schema: classificationSchema,
        maxTokens: 2000,
        effort: 'low',
      })
      .finally(() => { timings.classifyMs = Date.now() - tClassify; }),
    searchTask(),
  ]);

  if (classifyRes.status === 'rejected') {
    logger.error({ err: classifyRes.reason }, 'classifier failed');
    return escalate('llm_unavailable', null);
  }
  usage.llmCalls++;
  usage.inputTokens += classifyRes.value.usage.inputTokens;
  usage.outputTokens += classifyRes.value.usage.outputTokens;

  const classification = classifyRes.value.parsed;
  // If the classifier could not produce a verdict, do not guess: a person handles it.
  if (!classification) return escalate('llm_unavailable', null, { details: ['The input classifier returned no usable result'] });
  base.guardrails.intent = classification.intent;
  const triage = triageOf(classification);

  // ---- Decision 1: classifier outcome ---------------------------------------------------------
  const pre = decideFromClassification(classification);
  if (pre.kind === 'escalate') return escalate(pre.reason, triage, { details: classification.escalation_topic ? [`Topic: ${classification.escalation_topic}`] : [] });
  if (pre.kind === 'decline') return finish('decline', DECLINE_REPLIES[pre.reason](tenant.name));
  if (pre.kind === 'smalltalk') return finish('smalltalk', `Hello! I'm the ${tenant.name} support assistant. How can I help you today?`);

  // ---- Retrieval outcome + coverage gate ------------------------------------------------------
  if (retrieveRes.status === 'rejected') {
    logger.error({ err: retrieveRes.reason }, 'retrieval failed');
    return escalate('retrieval_unavailable', triage);
  }
  const retrieval = retrieveRes.value;
  const searched = base.retrievalQuery ?? message;
  const log: RetrievalLog = {
    query: searched,
    coverage: retrieval.coverage,
    embeddingModel: retrieval.embeddingModel,
    chunks: retrieval.chunks.map((c) => ({ id: c.id, section: c.headingPath, similarity: c.similarity, vectorRank: c.vectorRank, keywordRank: c.keywordRank })),
  };
  base.retrieval = log;
  const debug = options.includeDebug ? { retrieval: log, generation: null as Generation | null } : undefined;

  if (!retrieval.coverage.covered) {
    await logKbGap(tenantId, searched);
    return escalate('no_kb_coverage', triage, { details: [`Top similarity ${retrieval.coverage.topSimilarity?.toFixed(3) ?? 'n/a'} is below the threshold ${retrieval.coverage.threshold}`] }, { debug });
  }

  // ---- Generation with output guardrails (one retry with feedback) ---------------------------
  const sources = toSources(retrieval.chunks);
  // Set when the pages were chosen by publish date ("the latest event"): tells the model and the judge that "latest" is supported.
  const selectionNote = retrieval.recency ? recencyNote(retrieval.recency.kind, retrieval.recency.pages) : undefined;
  const tGenerate = Date.now();
  let gen: Generation | null = null;
  let refused = false;
  let check: OutputCheck = { ok: false, problems: [], citations: [] };
  let groundingOk = true;
  let feedback: string[] | undefined;

  try {
    for (let attempt = 0; attempt <= MAX_GENERATION_RETRIES; attempt++) {
      base.guardrails.generationAttempts = attempt + 1;
      const res = await llm.structured({
        purpose: 'generate',
        model: env.GENERATION_MODEL,
        system: generationSystem(prompt),
        messages: [
          ...toApiMessages(history.turns),
          { role: 'user', content: generationUser(message, sources, feedback, history.summary, selectionNote) },
        ],
        schema: generationSchema,
        maxTokens: 4000,
        effort: env.GENERATION_EFFORT,
      });
      usage.llmCalls++;
      usage.inputTokens += res.usage.inputTokens;
      usage.outputTokens += res.usage.outputTokens;
      gen = res.parsed;
      refused = res.refused;
      if (refused || !gen || !gen.answerable) break; // nothing to verify; the decision step handles it

      check = checkOutput(gen, sources, config.instructions);
      groundingOk = true;
      if (check.ok && env.GROUNDING_CHECK === 'on') {
        const judged = await groundingJudge(llm, gen.answer, check.citations, sources, usage, selectionNote);
        base.guardrails.groundingChecked = true;
        if (judged && !judged.supported) {
          groundingOk = false;
          check = { ...check, ok: false, problems: [...check.problems, ...judged.unsupported_claims.map((c) => `Unsupported claim: ${c}`)] };
        }
      }
      if (check.ok || attempt === MAX_GENERATION_RETRIES) break;
      feedback = check.problems;
    }
  } catch (e) {
    if (e instanceof LlmUnavailableError) {
      logger.error({ err: e }, 'generation failed');
      return escalate('llm_unavailable', triage, {}, { debug });
    }
    throw e;
  }
  timings.generateMs = Date.now() - tGenerate;
  base.guardrails.outputProblems = check.problems;
  if (debug) debug.generation = gen;

  // Pages to link under the reply. Every address comes from the database, never from the model.
  const linksFor = (citations: VerifiedCitation[]): Links => {
    const cited = new Set(retrieval.chunks.filter((c) => citations.some((x) => x.chunkId === c.id)).map((c) => c.documentId));
    return {
      sources: pickSources(citations, retrieval.chunks),
      suggestions: pickSuggestions({ related: retrieval.related, excludeDocumentIds: cited, threshold: config.coverageThreshold, topSimilarity: retrieval.coverage.topSimilarity }),
    };
  };

  // ---- Decision 2: confidence gate and final outcome -----------------------------------------
  const confidence = gen && Number.isFinite(gen.confidence) ? Math.min(1, Math.max(0, gen.confidence)) : null;
  const post = decideAfterGeneration({ gen, refused, checksPassed: check.ok && groundingOk, confidenceThreshold: config.confidenceThreshold });

  if (post.kind === 'clarify') return finish('clarify', (gen as Generation).follow_up_question as string, { confidence, debug });

  if (post.kind === 'escalate') {
    if (post.reason === 'kb_does_not_answer') await logKbGap(tenantId, searched);
    const hasDraft = Boolean(gen?.answerable && gen.answer.trim());
    return escalate(
      post.reason,
      triage,
      {
        // The draft is held back from the customer but handed to the agent, who can verify and send it.
        draft: hasDraft ? (gen as Generation).answer : null,
        draftCitations: check.citations,
        details: [...check.problems, ...(gen?.escalation_reason ? [gen.escalation_reason] : [])],
      },
      // A draft that could not be verified was built from pages that ARE relevant, so offer them as reading (never as sources).
      // When the model says the documents do not answer the question it has already judged those pages unhelpful: suggesting them would contradict it.
      { confidence, debug, ...(post.reason === 'failed_grounding' ? { links: { sources: [], suggestions: linksFor([]).suggestions } } : {}) },
    );
  }

  return finish('answer', (gen as Generation).answer.trim(), { citations: check.citations, links: linksFor(check.citations), confidence, debug });
}

async function groundingJudge(
  llm: LlmClient,
  answer: string,
  citations: VerifiedCitation[],
  sources: Source[],
  usage: { inputTokens: number; outputTokens: number; llmCalls: number },
  note?: string,
) {
  const ids = new Set(citations.map((c) => c.sourceId));
  // The judge sees what the model saw: the page title and publish date as well as the passage.
  const cited = sources.filter((s) => ids.has(s.id)).map((s) => ({ id: s.id, text: `${sourceHeader(s.chunk)}
${s.chunk.text}` }));
  const res = await llm.structured({
    purpose: 'ground',
    model: env.CLASSIFIER_MODEL,
    system: groundingSystem,
    messages: [{ role: 'user', content: groundingUser(answer, cited, note) }],
    schema: groundingSchema,
    maxTokens: 2000,
    effort: 'low',
  });
  usage.llmCalls++;
  usage.inputTokens += res.usage.inputTokens;
  usage.outputTokens += res.usage.outputTokens;
  // A judge that returns nothing usable counts as "not supported": unverified answers are not sent.
  return res.parsed ?? { supported: false, unsupported_claims: ['The grounding check returned no usable result'] };
}

/** Records a question the KB could not answer so the weekly review can turn it into new content. Never throws. */
async function logKbGap(tenantId: string, message: string) {
  const query = maskPii(message).replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 300);
  try {
    await withTenant(tenantId, (tx) =>
      tx.kbGap.upsert({
        where: { tenantId_query: { tenantId, query } },
        create: { tenantId, query },
        update: { count: { increment: 1 }, lastSeen: new Date() },
      }),
    );
  } catch (err) {
    logger.warn({ err }, 'could not log KB gap');
  }
}
