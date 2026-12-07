import { forCustomer, isLinkRequest, linkRequestReply, linksForRequest, type Links } from './links';
import type { Conversation, Message, Prisma } from '@prisma/client';
import { env } from '../config/env';
import { withTenant, type Tx } from '../db/tenantContext';
import { sanitizeInput } from '../guardrails/inputRules';
import { cleanName, extractEmail, isOnlyEmail, maskEmail, parseEmail } from '../lib/email';
import { badRequest, conflict, notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { resolveLlm } from '../llm/tenantKey';
import { captureUsage, collectUsage, type Collector } from '../usage/collector';
import { conversationUsage } from '../usage/report';
import { enqueueContact, enqueueEscalation, enqueueFollowup, kickOutbox, patchHandoff, releaseEscalation, type HandoffMeta } from '../notify/outbox';
import type { LlmClient } from '../llm/types';
import { getCurrentConfig } from '../tenants/tenant.service';
import { answerQuestion, type AnswerOptions, type ChatAction, type ChatResult } from './answer';
import { discussingFrom } from './focus';
import { hasHistory, KEEP_AFTER_SUMMARY, MAX_VERBATIM_TURNS, type History, type Turn } from './history';
import { handoffSystem, handoffUser, summarizerSystem, summarizerUser } from './prompts';
import { summarySchema } from './schemas';

export type ConversationStatus = 'active' | 'escalated' | 'closed';

/** Shown while a conversation is with a human: the assistant stays quiet instead of talking over the team. */
const handoffReply = (contactEmail: string | null) =>
  contactEmail
    ? `Thanks, I've added that to your request. Our team will follow up by email at ${maskEmail(contactEmail)}.`
    : "Thanks, I've added that to your request. Our team will follow up, but we don't have your email address yet. Please type it here so they can reach you.";

/**
 * Playground chats run as this user. Their escalations are never emailed automatically, so testing the assistant
 * cannot reach a real client's inbox. An operator can still send one on purpose with "Resend email".
 */
export const TEST_USER_ID = 'admin-debug';

/** A visitor may correct their address a few times; beyond that it is almost certainly abuse. */
const MAX_CONTACT_UPDATES = 3;

interface ConversationMeta {
  /** How many of the oldest messages are already folded into `conversation.summary`. */
  summarizedCount?: number;
  handoff?: HandoffMeta;
  contactUpdates?: number;
}

export interface ChatTurnInput {
  conversationId?: string;
  /** Your own id for the end customer. When set on a conversation, later requests must present the same one. */
  userId?: string;
  message: string;
}

export interface ChatTurnResult extends ChatResult {
  /** Null only when an invalid first message was rejected before any conversation was created. */
  conversationId: string | null;
  messageId: string | null;
  conversationStatus: ConversationStatus | null;
  /** True once handed to a human while we still have no way to reach the visitor. */
  needsContact: boolean;
}

const asJson = (v: unknown) => v as Prisma.InputJsonValue;
const metaOf = (c: Conversation) => (c.metadata ?? {}) as ConversationMeta;
const roleOf = (m: Pick<Message, 'role'>): Turn['role'] => (m.role === 'user' ? 'user' : 'assistant'); // agent replies read as assistant turns

// --------------------------------------------------------------------------
// Loading
// --------------------------------------------------------------------------

async function loadConversation(tenantId: string, id: string, userId?: string): Promise<Conversation> {
  const conv = await withTenant(tenantId, (tx) => tx.conversation.findUnique({ where: { id } }));
  // The same "not found" for a wrong tenant, a wrong id and a wrong user: never confirm that a conversation exists.
  if (!conv || (conv.externalUserId && conv.externalUserId !== userId)) throw notFound('Conversation not found');
  return conv;
}

async function readHistory(tenantId: string, conv: Conversation): Promise<History & { count: number }> {
  const rows = await withTenant(tenantId, (tx) =>
    tx.message.findMany({
      where: { conversationId: conv.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      skip: metaOf(conv).summarizedCount ?? 0,
      take: 200,
    }),
  );
  return { summary: conv.summary, turns: rows.map((m) => ({ role: roleOf(m), content: m.content })), count: rows.length };
}

/** What the most recent assistant message was: the pages it linked and whether it was a clarifying question. */
async function lastAssistant(tenantId: string, conversationId: string): Promise<{ links: Links | null; wasClarify: boolean }> {
  const last = await withTenant(tenantId, (tx) =>
    tx.message.findFirst({ where: { conversationId, role: 'assistant' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { guardrail: true } }),
  );
  const g = last?.guardrail as { links?: Links; action?: string } | null;
  return {
    links: g?.links ? { sources: g.links.sources ?? [], suggestions: g.links.suggestions ?? [] } : null,
    wasClarify: g?.action === 'clarify',
  };
}

// --------------------------------------------------------------------------
// Writing
// --------------------------------------------------------------------------

/** Messages are ordered by createdAt; keep it strictly increasing so a fast reply never ties with its question. */
async function nextTimestamp(tx: Tx, conversationId: string): Promise<Date> {
  const last = await tx.message.findFirst({ where: { conversationId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
  return new Date(Math.max(Date.now(), (last?.createdAt.getTime() ?? 0) + 1));
}

async function insertMessage(tenantId: string, conversationId: string, data: Omit<Prisma.MessageUncheckedCreateInput, 'tenantId' | 'conversationId' | 'createdAt'>) {
  return withTenant(tenantId, async (tx) => {
    const createdAt = await nextTimestamp(tx, conversationId);
    const msg = await tx.message.create({ data: { ...data, tenantId, conversationId, createdAt } });
    await tx.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
    return msg;
  });
}

// --------------------------------------------------------------------------
// The turn
// --------------------------------------------------------------------------

/**
 * One customer turn. Everything the turn spends (each model call and the question's embedding) is gathered in a usage
 * collector and written when the turn ends, even if it fails part-way: the money was spent either way.
 */
export async function chatTurn(tenantId: string, input: ChatTurnInput, options: AnswerOptions = {}): Promise<ChatTurnResult> {
  return collectUsage(tenantId, (usage) => chatTurnInner(tenantId, input, options, usage));
}

async function chatTurnInner(tenantId: string, input: ChatTurnInput, options: AnswerOptions, usage: Collector): Promise<ChatTurnResult> {
  let conv = input.conversationId ? await loadConversation(tenantId, input.conversationId, input.userId) : null;
  if (conv?.status === 'closed') throw conflict('This conversation is closed. Start a new one.');

  // Empty or oversized input is bounced without creating a conversation or storing anything.
  const input_ = sanitizeInput(input.message);
  if (!input_.ok) {
    const r = await answerQuestion(tenantId, input.message, options);
    return { ...r, conversationId: conv?.id ?? null, messageId: null, conversationStatus: (conv?.status as ConversationStatus) ?? null, needsContact: false };
  }
  const message = input_.text;

  conv ??= await withTenant(tenantId, (tx) => tx.conversation.create({ data: { tenantId, externalUserId: input.userId ?? null } }));
  const conversationId = conv.id;
  const notifyClient = conv.externalUserId !== TEST_USER_ID;
  usage.conversationId = conversationId;
  usage.isTest = !notifyClient; // Playground chats are real spend but not customer traffic

  const history = await readHistory(tenantId, conv);
  await insertMessage(tenantId, conversationId, { role: 'user', content: message });

  // The visitor may type their email straight into the chat, which is how API integrators without a form will do it.
  const typedEmail = extractEmail(message);

  // ---- Already with a human: the bot does not answer, the message is simply recorded ----
  if (conv.status === 'escalated') {
    const config = await getCurrentConfig(tenantId);
    const current = conv;
    let contactEmail = current.contactEmail;
    const provided = !!typedEmail && typedEmail !== contactEmail && (metaOf(current).contactUpdates ?? 0) < MAX_CONTACT_UPDATES;
    if (provided) contactEmail = typedEmail;

    await withTenant(tenantId, async (tx) => {
      if (provided) {
        await saveContact(tx, current, { email: typedEmail! });
        if (notifyClient) {
          await releaseEscalation(tx, tenantId, conversationId); // the held hand-off email can go now, with the address
          await enqueueContact(tx, tenantId, conversationId);
        }
      } else if (notifyClient && !(typedEmail && isOnlyEmail(message))) {
        // A real message, not just contact details: let the client know, at most once per throttle window.
        await enqueueFollowup(tx, tenantId, conversationId);
      }
    });
    if (notifyClient) kickOutbox();

    const text = handoffReply(contactEmail);
    const reply = await insertMessage(tenantId, conversationId, {
      role: 'assistant',
      content: text,
      escalated: true,
      configVersion: config.version,
      guardrail: asJson({ action: 'handoff' }),
    });
    return {
      action: 'handoff', reply: text, citations: [], links: { sources: [], suggestions: [] }, confidence: null, escalation: null,
      guardrails: { inputFlags: input_.flags, intent: null, generationAttempts: 0, outputProblems: [], groundingChecked: false },
      usage: { inputTokens: 0, outputTokens: 0, llmCalls: 0 }, timings: { totalMs: 0 }, configVersion: config.version,
      retrievalQuery: null, retrieval: null,
      conversationId, messageId: reply.id, conversationStatus: 'escalated', needsContact: !contactEmail,
    };
  }

  // ---- "Give me the link for that": hand back the page the last answer came from, with no model call ----
  const prior = await lastAssistant(tenantId, conversationId);
  if (isLinkRequest(message)) {
    const previous = linksForRequest(prior.links);
    if (previous) {
      const config = await getCurrentConfig(tenantId);
      const text = linkRequestReply(previous);
      const reply = await insertMessage(tenantId, conversationId, {
        role: 'assistant',
        content: text,
        configVersion: config.version,
        guardrail: asJson({ action: 'answer', intent: 'link_request', inputFlags: input_.flags, links: previous }),
      });
      return {
        action: 'answer', reply: text, citations: [], links: previous, confidence: null, escalation: null,
        guardrails: { inputFlags: input_.flags, intent: null, generationAttempts: 0, outputProblems: [], groundingChecked: false },
        usage: { inputTokens: 0, outputTokens: 0, llmCalls: 0 }, timings: { totalMs: 0 }, configVersion: config.version,
        retrievalQuery: null, retrieval: null,
        conversationId, messageId: reply.id, conversationStatus: conv.status as ConversationStatus, needsContact: false,
      };
    }
  }

  // ---- Normal turn ----
  const result = await answerQuestion(tenantId, message, {
    ...options,
    history: { summary: history.summary, turns: history.turns },
    discussing: discussingFrom(prior.links),
    previousWasClarify: prior.wasClarify,
  });

  let llm: LlmClient | undefined;
  try { llm = captureUsage(options.llm ?? (await resolveLlm(tenantId)).llm); } catch { llm = undefined; }

  if (result.action === 'escalate' && result.escalation) {
    result.escalation.conversationSummary = await handoffNote(llm, history, message, result);
  }

  const escalated = result.action === 'escalate';
  const assistantMsg = await withTenant(tenantId, async (tx) => {
    const createdAt = await nextTimestamp(tx, conversationId);
    const msg = await tx.message.create({
      data: {
        tenantId, conversationId, createdAt,
        role: 'assistant',
        content: result.reply,
        citations: asJson(result.citations),
        retrieval: result.retrieval ? asJson(result.retrieval) : undefined,
        guardrail: asJson({
          action: result.action,
          intent: result.guardrails.intent,
          inputFlags: result.guardrails.inputFlags,
          generationAttempts: result.guardrails.generationAttempts,
          outputProblems: result.guardrails.outputProblems,
          groundingChecked: result.guardrails.groundingChecked,
          stopReasons: result.guardrails.stopReasons ?? [],
          retrievalQuery: result.retrievalQuery,
          links: result.links, // raw addresses; customers receive them tagged, see forCustomer()
          escalation: result.escalation, // includes the held-back draft: agent-side only, never returned to customers
        }),
        configVersion: result.configVersion,
        confidence: result.confidence,
        escalated,
        tokensIn: result.usage.inputTokens,
        tokensOut: result.usage.outputTokens,
        latencyMs: result.timings.totalMs,
      },
    });
    const fresh = await tx.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    const meta = metaOf(fresh);
    if (escalated && result.escalation) {
      meta.handoff = { reason: result.escalation.reason, summary: result.escalation.conversationSummary ?? '', at: new Date().toISOString(), ...(notifyClient ? { channel: 'email' as const, notifyStatus: 'pending' as const } : {}) };
    }
    await tx.conversation.update({
      where: { id: conversationId },
      data: { status: escalated ? 'escalated' : fresh.status, metadata: asJson(meta), updatedAt: new Date() },
    });
    if (escalated) {
      // Written in the same transaction as the status change: a hand-off can never exist without its notification.
      if (typedEmail && !fresh.contactEmail) await saveContact(tx, fresh, { email: typedEmail });
      if (notifyClient) await enqueueEscalation(tx, tenantId, conversationId, { hasContact: !!(typedEmail || fresh.contactEmail) });
    }
    return msg;
  });
  usage.messageId = assistantMsg.id;

  // ---- Memory upkeep: fold old turns into the rolling summary once the verbatim window overflows ----
  const turnsNow: Turn[] = [...history.turns, { role: 'user', content: message }, { role: 'assistant', content: result.reply }];
  if (!escalated && llm && turnsNow.length > MAX_VERBATIM_TURNS) {
    await compactMemory(tenantId, conversationId, turnsNow, llm);
  }

  if (escalated && notifyClient) kickOutbox();

  return {
    ...result, conversationId, messageId: assistantMsg.id,
    conversationStatus: escalated ? 'escalated' : (conv.status as ConversationStatus),
    needsContact: escalated && !conv.contactEmail && !typedEmail,
  };
}

/** A hand-off note for the agent. On any failure the triage summary (and rolling summary) stand in. */
async function handoffNote(llm: LlmClient | undefined, history: History, message: string, result: ChatResult): Promise<string> {
  const fallback = [history.summary.trim(), result.escalation?.triage?.summary].filter(Boolean).join(' | ');
  // No paid call to write a note when the reason is that the budget is spent.
  if (!llm || !hasHistory(history) || result.escalation?.reason === 'budget_exhausted') return result.escalation?.triage?.summary ?? fallback;
  try {
    const res = await llm.structured({
      purpose: 'summarize',
      model: env.CLASSIFIER_MODEL,
      system: handoffSystem,
      messages: [{ role: 'user', content: handoffUser(history.summary, history.turns, message, result.escalation?.reason ?? 'unknown') }],
      schema: summarySchema,
      maxTokens: 1500,
      effort: 'low',
    });
    result.usage.llmCalls++;
    result.usage.inputTokens += res.usage.inputTokens;
    result.usage.outputTokens += res.usage.outputTokens;
    return res.parsed?.summary.trim() || fallback;
  } catch (err) {
    logger.warn({ err }, 'handoff summary failed; using the triage summary');
    return fallback;
  }
}

async function compactMemory(tenantId: string, conversationId: string, turns: Turn[], llm: LlmClient) {
  // Fold everything except the most recent turns, and end the folded part on a complete exchange so the
  // verbatim window that remains starts with a customer turn.
  let fold = turns.length - KEEP_AFTER_SUMMARY;
  while (fold < turns.length && turns[fold]?.role !== 'user') fold++;
  if (fold <= 0 || fold >= turns.length) return;

  try {
    const conv = await withTenant(tenantId, (tx) => tx.conversation.findUniqueOrThrow({ where: { id: conversationId } }));
    const res = await llm.structured({
      purpose: 'summarize',
      model: env.CLASSIFIER_MODEL,
      system: summarizerSystem,
      messages: [{ role: 'user', content: summarizerUser(conv.summary, turns.slice(0, fold)) }],
      schema: summarySchema,
      maxTokens: 1500,
      effort: 'low',
    });
    const summary = res.parsed?.summary.trim();
    if (!summary) return;
    await withTenant(tenantId, async (tx) => {
      const fresh = await tx.conversation.findUniqueOrThrow({ where: { id: conversationId } });
      const meta = metaOf(fresh);
      meta.summarizedCount = (meta.summarizedCount ?? 0) + fold;
      await tx.conversation.update({ where: { id: conversationId }, data: { summary, metadata: asJson(meta) } });
    });
  } catch (err) {
    // Not fatal: the turns simply stay verbatim and the next turn tries again.
    logger.warn({ err }, 'memory summarisation failed');
  }
}

// --------------------------------------------------------------------------
// Reading and agent actions
// --------------------------------------------------------------------------

/** The page links stored with an assistant message, tagged for the customer. Older messages have none. */
function storedLinks(guardrail: unknown) {
  const raw = (guardrail as { links?: Links } | null)?.links;
  return forCustomer({ sources: raw?.sources ?? [], suggestions: raw?.suggestions ?? [] });
}

/** What a customer may see of their own conversation. Guardrail data, drafts and triage stay agent-side. */
export async function getConversationForCustomer(tenantId: string, id: string, userId?: string) {
  const conv = await loadConversation(tenantId, id, userId);
  const messages = await withTenant(tenantId, (tx) =>
    tx.message.findMany({ where: { conversationId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 500 }),
  );
  return {
    id: conv.id,
    status: conv.status,
    // Whether we hold an address, never the address itself.
    needsContact: conv.status === 'escalated' && !conv.contactEmail,
    messages: messages.map((m) => ({ id: m.id, role: m.role, content: m.content, citations: m.citations, links: storedLinks(m.guardrail), createdAt: m.createdAt })),
  };
}

export async function listConversations(tenantId: string, opts: { status?: ConversationStatus; limit?: number } = {}) {
  const rows = await withTenant(tenantId, (tx) =>
    tx.conversation.findMany({
      where: opts.status ? { status: opts.status } : {},
      orderBy: { updatedAt: 'desc' },
      take: Math.min(opts.limit ?? 50, 200),
      include: { _count: { select: { messages: true } } },
    }),
  );
  const usage = await conversationUsage(tenantId, rows.map((c) => c.id));
  return rows.map((c) => ({
    usage: usage.get(c.id) ?? null,
    id: c.id, status: c.status, externalUserId: c.externalUserId, contactEmail: c.contactEmail, messages: c._count.messages,
    summary: c.summary, handoff: metaOf(c).handoff ?? null, createdAt: c.createdAt, updatedAt: c.updatedAt,
  }));
}

/** Everything, for an agent: includes each assistant message's guardrail results, retrieval and held-back draft. */
export async function getConversationForAgent(tenantId: string, id: string) {
  const conv = await withTenant(tenantId, (tx) => tx.conversation.findUnique({ where: { id } }));
  if (!conv) throw notFound('Conversation not found');
  const messages = await withTenant(tenantId, (tx) =>
    tx.message.findMany({ where: { conversationId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 500 }),
  );
  const notifications = await withTenant(tenantId, (tx) =>
    tx.notificationOutbox.findMany({ where: { tenantId, conversationId: id }, orderBy: { createdAt: 'desc' }, take: 20 }),
  );
  const usage = (await conversationUsage(tenantId, [id])).get(id) ?? null;
  return { conversation: { ...conv, handoff: metaOf(conv).handoff ?? null }, messages, notifications, usage };
}

/** A human agent's reply. It becomes part of the history the assistant sees if the conversation is later reopened. */
export async function addAgentReply(tenantId: string, id: string, content: string, authorUserId?: string) {
  const conv = await withTenant(tenantId, (tx) => tx.conversation.findUnique({ where: { id } }));
  if (!conv) throw notFound('Conversation not found');
  if (conv.status === 'closed') throw conflict('Conversation is closed');
  return insertMessage(tenantId, id, { role: 'agent', content, authorUserId: authorUserId ?? null, guardrail: asJson({ action: 'agent_reply' }) });
}

/** The status of one conversation, or 404. Used to keep agents away from chats that are still with the assistant. */
export async function conversationStatus(tenantId: string, id: string): Promise<ConversationStatus> {
  const conv = await withTenant(tenantId, (tx) => tx.conversation.findUnique({ where: { id }, select: { status: true } }));
  if (!conv) throw notFound('Conversation not found');
  return conv.status as ConversationStatus;
}

/** `active` hands the conversation back to the assistant; `closed` ends it. */
export async function setConversationStatus(tenantId: string, id: string, status: 'active' | 'closed') {
  const res = await withTenant(tenantId, (tx) => tx.conversation.updateMany({ where: { id }, data: { status } }));
  if (res.count === 0) throw notFound('Conversation not found');
}

/** Stores the visitor's contact details and counts the change. Runs inside the caller's transaction. */
async function saveContact(tx: Tx, conv: Conversation, contact: { email: string; name?: string | null }) {
  // One statement, touching only its own keys, so it cannot overwrite what the notification worker writes meanwhile.
  await tx.$executeRaw`
    UPDATE conversations
    SET contact_email = ${contact.email},
        contact_name = COALESCE(${contact.name ?? null}, contact_name),
        metadata = jsonb_set(metadata, '{contactUpdates}', to_jsonb(COALESCE((metadata->>'contactUpdates')::int, 0) + 1)),
        updated_at = now()
    WHERE id = ${conv.id}::uuid`;
}

/**
 * The visitor's own contact details, given through the widget form after a hand-off. The client's team can only
 * reply to this address, so it is validated, limited per conversation, and passed on to them by email.
 */
export async function setConversationContact(tenantId: string, id: string, userId: string | undefined, input: { email: string; name?: string }) {
  const conv = await loadConversation(tenantId, id, userId);
  if (conv.status !== 'escalated') throw conflict('Contact details are only needed once a conversation has been handed to our team.');
  const email = parseEmail(input.email);
  if (!email) throw badRequest('Please enter a valid email address.');
  if ((metaOf(conv).contactUpdates ?? 0) >= MAX_CONTACT_UPDATES) throw conflict('Contact details were changed too many times on this conversation.');
  if (conv.contactEmail === email) return;
  await withTenant(tenantId, async (tx) => {
    await saveContact(tx, conv, { email, name: cleanName(input.name) });
    if (conv.externalUserId !== TEST_USER_ID) {
      await releaseEscalation(tx, tenantId, id);
      await enqueueContact(tx, tenantId, id);
    }
  });
  kickOutbox();
}

/** Sends the hand-off email again, e.g. after the client's address was fixed or a send failed for good. */
export async function resendHandoff(tenantId: string, id: string) {
  const conv = await withTenant(tenantId, (tx) => tx.conversation.findUnique({ where: { id } }));
  if (!conv) throw notFound('Conversation not found');
  if (!metaOf(conv).handoff) throw conflict('This conversation was never handed to a human.');
  await withTenant(tenantId, async (tx) => {
    await patchHandoff(tx, id, { notifyStatus: 'pending', notifyError: undefined });
    await enqueueEscalation(tx, tenantId, id, { now: true });
  });
  kickOutbox();
}

export type { ChatAction };
