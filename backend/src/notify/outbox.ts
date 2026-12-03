import { Prisma } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { withTenant, type Tx } from '../db/tenantContext';
import { logger } from '../lib/logger';
import { fromAddress, getMailer, MailNotConfigured } from './mailer';
import { buildEmail, type NotifyContext, type TranscriptLine } from './templates';

export type NotifyKind = 'escalation' | 'contact' | 'followup';

const MAX_ATTEMPTS = 5;
/** Delay before the next attempt after attempt N failed. */
const BACKOFF_MINUTES = [1, 5, 15, 60];
const STALE_LOCK_MS = 5 * 60_000;
const TRANSCRIPT_LIMIT = 60;

export type HandoffMeta = {
  reason?: string;
  summary?: string;
  at?: string;
  channel?: 'email';
  notifyStatus?: 'pending' | 'sent' | 'failed';
  notifiedAt?: string;
  notifyError?: string;
};

// --------------------------------------------------------------------------
// Enqueue (called inside the transaction of the event that caused the notification)
// --------------------------------------------------------------------------

/**
 * The hand-off email. Unless the visitor's address is already known it is held for CONTACT_WAIT_MINUTES, so that a
 * single email can carry it (see releaseEscalation). `now: true` is for an operator resending on purpose.
 */
export function enqueueEscalation(tx: Tx, tenantId: string, conversationId: string, opts: { hasContact?: boolean; now?: boolean } = {}) {
  const wait = opts.now || opts.hasContact ? 0 : env.CONTACT_WAIT_MINUTES;
  return tx.notificationOutbox.create({ data: { tenantId, conversationId, kind: 'escalation', nextAttemptAt: new Date(Date.now() + wait * 60_000) } });
}

/** The visitor's address has arrived: a held hand-off email no longer needs to wait. */
export async function releaseEscalation(tx: Tx, tenantId: string, conversationId: string) {
  await tx.notificationOutbox.updateMany({
    where: { tenantId, conversationId, kind: 'escalation', status: 'pending', nextAttemptAt: { gt: new Date() } },
    data: { nextAttemptAt: new Date() },
  });
}

/**
 * The visitor left their address after the client was already emailed without it. A hand-off email that has not
 * been sent yet picks the address up by itself, so only then is nothing needed. One that is being sent right now may
 * have read the conversation before the address was saved, so that case still gets its own email.
 */
export async function enqueueContact(tx: Tx, tenantId: string, conversationId: string) {
  const waiting = await tx.notificationOutbox.findFirst({ where: { tenantId, conversationId, kind: 'escalation', status: 'pending' } });
  if (waiting) return;
  await tx.notificationOutbox.create({ data: { tenantId, conversationId, kind: 'contact' } });
}

/**
 * Debounced: if an email is already waiting it will carry this message too. Otherwise one is scheduled, no sooner
 * than FOLLOWUP_EMAIL_MINUTES after the previous email, so a chatty visitor cannot flood the client's inbox.
 */
export async function enqueueFollowup(tx: Tx, tenantId: string, conversationId: string) {
  const waiting = await tx.notificationOutbox.findFirst({ where: { tenantId, conversationId, status: { in: ['pending', 'sending'] } } });
  if (waiting) return;
  const last = await tx.notificationOutbox.findFirst({ where: { tenantId, conversationId, status: 'sent' }, orderBy: { sentAt: 'desc' } });
  const earliest = (last?.sentAt?.getTime() ?? 0) + env.FOLLOWUP_EMAIL_MINUTES * 60_000;
  await tx.notificationOutbox.create({ data: { tenantId, conversationId, kind: 'followup', nextAttemptAt: new Date(Math.max(Date.now(), earliest)) } });
}

// --------------------------------------------------------------------------
// Sending
// --------------------------------------------------------------------------

interface Claimed {
  id: string;
  tenant_id: string;
  conversation_id: string;
  kind: NotifyKind;
  attempts: number;
}

/**
 * Under the test runner the dev database also holds real tenants, so the worker and the idle-close sweep may only
 * touch tenants a test registered here. Without this, a test run could send (or fail) a real client's pending email.
 */
const testTenants = new Set<string>();
const underTest = () => !!process.env.VITEST;
export function allowTenantInTests(tenantId: string) {
  testTenants.add(tenantId);
}

/** Atomically takes due rows. SKIP LOCKED keeps two workers (or two server instances) from sending the same email. */
async function claim(limit: number): Promise<Claimed[]> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - STALE_LOCK_MS);
  if (underTest() && !testTenants.size) return [];
  const scope = underTest() ? Prisma.sql`AND tenant_id = ANY(${[...testTenants]}::uuid[])` : Prisma.empty;
  return prisma.$queryRaw<Claimed[]>`
    UPDATE notification_outbox SET status = 'sending', locked_at = ${now}, attempts = attempts + 1
    WHERE id IN (
      SELECT id FROM notification_outbox
      WHERE ((status = 'pending' AND next_attempt_at <= ${now}) OR (status = 'sending' AND locked_at < ${staleBefore})) ${scope}
      ORDER BY next_attempt_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, tenant_id, conversation_id, kind, attempts`;
}

/** Retrying cannot fix these, so the notification is marked failed immediately. */
class Permanent extends Error {}

async function buildContext(row: Claimed): Promise<NotifyContext> {
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: row.tenant_id } });
  return withTenant(row.tenant_id, async (tx) => {
    const conv = await tx.conversation.findUnique({ where: { id: row.conversation_id } });
    if (!conv) throw new Permanent('Conversation no longer exists');
    const config = await tx.tenantConfig.findFirst({ where: { tenantId: row.tenant_id }, orderBy: { version: 'desc' } });
    const recipients = config?.escalationEmails ?? [];
    if (!recipients.length) throw new Permanent('No escalation emails are set for this tenant. Add them in Settings, then resend.');

    const handoff = ((conv.metadata ?? {}) as { handoff?: HandoffMeta }).handoff ?? {};
    const messages = await tx.message.findMany({ where: { conversationId: conv.id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 500 });

    let since = new Date(0);
    if (row.kind !== 'escalation') {
      const prev = await tx.notificationOutbox.findFirst({ where: { tenantId: row.tenant_id, conversationId: conv.id, status: 'sent' }, orderBy: { sentAt: 'desc' } });
      since = prev?.sentAt ?? since;
    }
    const lines: TranscriptLine[] = messages
      // The stock "our team has your request" reply is noise to the client.
      .filter((m) => (m.guardrail as { action?: string } | null)?.action !== 'handoff')
      .filter((m) => (row.kind === 'escalation' ? true : row.kind === 'followup' ? m.role === 'user' && m.createdAt > since : false))
      .slice(-TRANSCRIPT_LIMIT)
      .map((m) => ({ who: m.role === 'user' ? 'Visitor' : m.role === 'agent' ? 'Team' : 'Assistant', text: m.content, at: m.createdAt }));

    const draft =
      [...messages]
        .reverse()
        .map((m) => (m.guardrail as { escalation?: { draft?: string | null } } | null)?.escalation?.draft)
        .find(Boolean) ?? null;
    const domain = fromAddress()?.match(/@([^>\s]+)/)?.[1] ?? 'localhost';

    return {
      kind: row.kind,
      tenantName: tenant.name,
      conversationId: conv.id,
      recipients,
      contactEmail: conv.contactEmail,
      contactName: conv.contactName,
      reason: handoff.reason ?? null,
      summary: handoff.summary ?? conv.summary,
      draft,
      transcript: lines,
      threadId: `<handoff-${conv.id}@${domain}>`,
    };
  });
}

/**
 * Merges `patch` into metadata.handoff in one statement. A read-modify-write of the whole metadata blob would lose
 * updates made at the same moment by the chat path (for example the visitor's contact-change counter).
 * updated_at is left alone on purpose: sending an email is not conversation activity, and idle auto-close counts from activity.
 */
export async function patchHandoff(tx: Tx, conversationId: string, patch: Partial<HandoffMeta>) {
  await tx.$executeRaw`
    UPDATE conversations
    SET metadata = jsonb_set(metadata, '{handoff}', COALESCE(metadata->'handoff', '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)
    WHERE id = ${conversationId}::uuid`;
}

async function setNotifyStatus(row: Claimed, status: 'sent' | 'failed', error?: string) {
  await withTenant(row.tenant_id, (tx) =>
    patchHandoff(tx, row.conversation_id, {
      channel: 'email',
      notifyStatus: status,
      ...(status === 'sent' ? { notifiedAt: new Date().toISOString(), notifyError: undefined } : { notifyError: error }),
    }),
  );
}

async function deliver(row: Claimed) {
  try {
    const ctx = await buildContext(row);
    await getMailer().send(buildEmail(ctx));
    await prisma.notificationOutbox.update({ where: { id: row.id }, data: { status: 'sent', sentAt: new Date(), lockedAt: null, lastError: null } });
    if (row.kind === 'escalation') await setNotifyStatus(row, 'sent');
    logger.info({ outboxId: row.id, kind: row.kind, recipients: ctx.recipients.length }, 'handoff email sent');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const permanent = err instanceof Permanent || err instanceof MailNotConfigured;
    const final = permanent || row.attempts >= MAX_ATTEMPTS;
    const delay = BACKOFF_MINUTES[Math.min(row.attempts - 1, BACKOFF_MINUTES.length - 1)]! * 60_000;
    await prisma.notificationOutbox
      .update({
        where: { id: row.id },
        data: { status: final ? 'failed' : 'pending', lockedAt: null, lastError: message.slice(0, 500), nextAttemptAt: new Date(Date.now() + delay) },
      })
      .catch(() => undefined);
    if (final && row.kind === 'escalation') await setNotifyStatus(row, 'failed', message.slice(0, 300)).catch(() => undefined);
    logger.warn({ outboxId: row.id, kind: row.kind, attempts: row.attempts, final, err: message }, 'handoff email failed');
  }
}

let running = false;

/** Sends everything that is due. Safe to call from anywhere: overlapping calls collapse into one. */
export async function processOutbox(): Promise<number> {
  if (running) return 0;
  running = true;
  let handled = 0;
  try {
    for (;;) {
      const rows = await claim(10);
      if (!rows.length) break;
      for (const row of rows) {
        await deliver(row);
        handled++;
      }
    }
  } catch (err) {
    logger.error({ err }, 'outbox processing failed');
  } finally {
    running = false;
  }
  return handled;
}

/** Fire-and-forget nudge after a commit, so a hand-off email goes out in seconds instead of waiting for the next tick. */
export function kickOutbox() {
  void processOutbox();
}

// --------------------------------------------------------------------------
// Housekeeping
// --------------------------------------------------------------------------

/** Closes escalated conversations nobody has touched for `days`. Tenant by tenant, because the tables are row-level secured. */
export async function closeIdleEscalations(days = env.ESCALATION_AUTOCLOSE_DAYS): Promise<number> {
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const all = await prisma.tenant.findMany({ select: { id: true } });
  const tenants = underTest() ? all.filter((t) => testTenants.has(t.id)) : all;
  let closed = 0;
  for (const t of tenants) {
    const res = await withTenant(t.id, (tx) => tx.conversation.updateMany({ where: { status: 'escalated', updatedAt: { lt: cutoff } }, data: { status: 'closed' } }));
    closed += res.count;
  }
  if (closed) logger.info({ closed, days }, 'closed idle escalated conversations');
  return closed;
}

let timers: NodeJS.Timeout[] = [];

export function startNotifyWorker() {
  if (timers.length) return;
  timers = [
    setInterval(() => void processOutbox(), 15_000),
    setInterval(() => void closeIdleEscalations().catch((err) => logger.error({ err }, 'auto-close failed')), 60 * 60_000),
  ];
  for (const t of timers) t.unref();
  kickOutbox(); // pick up anything left pending by a restart
}

export function stopNotifyWorker() {
  for (const t of timers) clearInterval(t);
  timers = [];
}
