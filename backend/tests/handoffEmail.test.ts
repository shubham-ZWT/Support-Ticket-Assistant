import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// The suite below runs without the contact wait so each case is quick; the "held" block turns it on explicitly.
vi.hoisted(() => {
  process.env.CONTACT_WAIT_MINUTES = '0';
});
import { chatTurn, getConversationForAgent, getConversationForCustomer, resendHandoff, setConversationContact, setConversationStatus, TEST_USER_ID } from '../src/chat/conversation';
import { env } from '../src/config/env';
import { prisma } from '../src/db/prisma';
import { withTenant } from '../src/db/tenantContext';
import { extractEmail, isOnlyEmail, maskEmail, parseEmail } from '../src/lib/email';
import { setMailer, type MailMessage } from '../src/notify/mailer';
import { allowTenantInTests, closeIdleEscalations, processOutbox } from '../src/notify/outbox';
import { createTenant, updateConfig } from '../src/tenants/tenant.service';
import { classification, FakeLlm } from './helpers/fakeLlm';

const suffix = Date.now().toString(36);
const CLIENT_TEAM = ['support@acme-client.test', 'owner@acme-client.test'];
const cfg = {
  tone: 'friendly',
  instructions: '',
  language: 'en',
  alwaysEscalate: [],
  escalationEmails: CLIENT_TEAM,
  coverageThreshold: 0.1,
  confidenceThreshold: 0.7,
  fallbackMessage: 'I am passing you to our team.',
};

let tenantId: string;
let noRecipientsTenantId: string;
const sent: MailMessage[] = [];
let failNext = 0;

const wantsHuman = (summary = 'Visitor wants a refund exception') =>
  new FakeLlm({ classify: () => classification({ intent: 'needs_human', summary }), summarize: () => ({ summary }) });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs the worker until nothing for this conversation is due. A background kick may hold the lock, hence the loop. */
async function settle(conversationId: string) {
  for (let i = 0; i < 80; i++) {
    await processOutbox();
    const due = await prisma.notificationOutbox.count({ where: { conversationId, status: { in: ['pending', 'sending'] }, nextAttemptAt: { lte: new Date() } } });
    if (!due) return;
    await sleep(50);
  }
  throw new Error('outbox did not settle');
}

const rows = (conversationId: string) => prisma.notificationOutbox.findMany({ where: { conversationId }, orderBy: { createdAt: 'asc' } });
const mailsFor = (needle: string) => sent.filter((m) => m.subject.includes(needle));

beforeAll(async () => {
  setMailer({
    async send(m) {
      if (failNext > 0) {
        failNext--;
        throw new Error('smtp down');
      }
      sent.push(m);
    },
  });
  tenantId = (await createTenant({ name: 'Acme Co', slug: `ho-${suffix}`, config: cfg })).tenant.id;
  noRecipientsTenantId = (await createTenant({ name: 'No Inbox', slug: `ho-n-${suffix}`, config: { ...cfg, escalationEmails: [] } })).tenant.id;
  allowTenantInTests(tenantId);
  allowTenantInTests(noRecipientsTenantId);
});
afterEach(() => {
  sent.length = 0;
  failNext = 0;
});
afterAll(async () => {
  setMailer(null);
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, noRecipientsTenantId] } } });
  await prisma.$disconnect();
});

describe('email helpers', () => {
  it('parses, extracts and masks addresses', () => {
    expect(parseEmail(' Jane@Example.COM ')).toBe('jane@example.com');
    expect(parseEmail('not an email')).toBeNull();
    expect(parseEmail('a@b.co, c@d.co')).toBeNull();
    expect(extractEmail('sure, it is Jane.Doe@example.com.')).toBe('jane.doe@example.com');
    expect(extractEmail('no address here')).toBeNull();
    expect(isOnlyEmail('jane@example.com')).toBe(true);
    expect(isOnlyEmail('my email is jane@example.com')).toBe(true);
    expect(isOnlyEmail('jane@example.com please also check my order 123')).toBe(false);
    expect(maskEmail('jane.doe@example.com')).toBe('j***@example.com');
  });
});

describe('escalation email to the client', () => {
  it('emails every recipient once, with the visitor as Reply-To when they gave an address in the message', async () => {
    const t = await chatTurn(tenantId, { message: 'I want a person. My email is jane@example.com', userId: 'v1' }, { llm: wantsHuman() });
    expect(t.action).toBe('escalate');
    expect(t.needsContact).toBe(false);
    await settle(t.conversationId!);

    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail.to).toEqual(CLIENT_TEAM);
    expect(mail.replyTo).toBe('jane@example.com');
    expect(mail.subject).toContain('[Acme Co]');
    expect(mail.text).toContain('Visitor wants a refund exception'); // the summary
    expect(mail.text).toContain('I want a person'); // the transcript
    expect(mail.html).toContain('Reply to this email');

    const agent = await getConversationForAgent(tenantId, t.conversationId!);
    expect(agent.conversation.handoff).toMatchObject({ channel: 'email', notifyStatus: 'sent' });
    expect(agent.notifications.map((n) => [n.kind, n.status])).toEqual([['escalation', 'sent']]);
  });

  it('without an address it still notifies the client, says so, and asks the visitor for one', async () => {
    const t = await chatTurn(tenantId, { message: 'human please', userId: 'v2' }, { llm: wantsHuman() });
    expect(t.needsContact).toBe(true);
    await settle(t.conversationId!);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.replyTo).toBeUndefined();
    expect(sent[0]!.text).toContain('has not left an email address yet');
    expect((await getConversationForCustomer(tenantId, t.conversationId!, 'v2')).needsContact).toBe(true);
  });

  it('HTML-escapes visitor text so it cannot inject markup into the email', async () => {
    const t = await chatTurn(tenantId, { message: 'human please <img src=x onerror=alert(1)>', userId: 'v-x' }, { llm: wantsHuman('<b>x</b>') });
    await settle(t.conversationId!);
    expect(sent[0]!.html).not.toContain('<img src=x');
    expect(sent[0]!.html).toContain('&lt;img src=x');
  });
});

describe('visitor contact details', () => {
  it('a later form submission is stored, emailed to the client with Reply-To, and never returned to the public API', async () => {
    const t = await chatTurn(tenantId, { message: 'human please', userId: 'v3' }, { llm: wantsHuman() });
    await settle(t.conversationId!);
    sent.length = 0;

    await setConversationContact(tenantId, t.conversationId!, 'v3', { email: ' Sam@Example.com ', name: 'Sam' });
    await settle(t.conversationId!);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.replyTo).toBe('sam@example.com');
    expect(sent[0]!.subject).toContain('visitor contact received');
    expect(sent[0]!.inReplyTo).toBeTruthy(); // grouped with the first email in the client's inbox

    const view = await getConversationForCustomer(tenantId, t.conversationId!, 'v3');
    expect(view.needsContact).toBe(false);
    expect(JSON.stringify(view)).not.toContain('sam@example.com');
  });

  it('an address typed into the chat is captured, and the bot confirms it with a masked version', async () => {
    const t1 = await chatTurn(tenantId, { message: 'human please', userId: 'v4' }, { llm: wantsHuman() });
    await settle(t1.conversationId!);
    sent.length = 0;

    const t2 = await chatTurn(tenantId, { message: 'my email is kim@example.com', userId: 'v4', conversationId: t1.conversationId! }, { llm: wantsHuman() });
    expect(t2.action).toBe('handoff');
    expect(t2.needsContact).toBe(false);
    expect(t2.reply).toContain('k***@example.com');
    expect(t2.reply).not.toContain('kim@example.com');
    await settle(t1.conversationId!);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.replyTo).toBe('kim@example.com');
  });

  it('rejects bad addresses, wrong visitors, non-escalated conversations, and too many changes', async () => {
    const t = await chatTurn(tenantId, { message: 'human please', userId: 'v5' }, { llm: wantsHuman() });
    const id = t.conversationId!;
    await expect(setConversationContact(tenantId, id, 'v5', { email: 'nope' })).rejects.toMatchObject({ status: 400 });
    await expect(setConversationContact(tenantId, id, 'someone-else', { email: 'a@example.com' })).rejects.toMatchObject({ status: 404 });
    for (const n of [1, 2, 3]) await setConversationContact(tenantId, id, 'v5', { email: `try${n}@example.com` });
    await expect(setConversationContact(tenantId, id, 'v5', { email: 'try4@example.com' })).rejects.toMatchObject({ status: 409 });

    const active = await chatTurn(tenantId, { message: 'hello', userId: 'v6' }, { llm: new FakeLlm({ classify: () => classification({ intent: 'smalltalk' }) }) });
    await expect(setConversationContact(tenantId, active.conversationId!, 'v6', { email: 'a@example.com' })).rejects.toMatchObject({ status: 409 });
  });
});

describe('visitor keeps writing after the hand-off', () => {
  it('sends one debounced follow-up that carries every new message, and never emails for a message that is only an address', async () => {
    const t1 = await chatTurn(tenantId, { message: 'human please', userId: 'v7' }, { llm: wantsHuman() });
    await settle(t1.conversationId!);
    sent.length = 0;
    const id = t1.conversationId!;
    const say = (message: string) => chatTurn(tenantId, { message, userId: 'v7', conversationId: id }, { llm: wantsHuman() });

    await say('Any update on this?');
    await say('Also my order number is 4411');
    const queued = (await rows(id)).filter((r) => r.kind === 'followup');
    expect(queued).toHaveLength(1); // the second message rides on the first
    expect(queued[0]!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 5 * 60_000); // held back by the throttle

    await settle(id);
    expect(sent).toHaveLength(0); // not due yet

    await prisma.notificationOutbox.update({ where: { id: queued[0]!.id }, data: { nextAttemptAt: new Date() } });
    await settle(id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('Any update on this?');
    expect(sent[0]!.text).toContain('order number is 4411');
    expect(sent[0]!.text).not.toContain('human please'); // only what is new
  });

  it('an address on its own is contact details, not a follow-up message', async () => {
    const t1 = await chatTurn(tenantId, { message: 'human please', userId: 'v8' }, { llm: wantsHuman() });
    await settle(t1.conversationId!);
    sent.length = 0;
    await chatTurn(tenantId, { message: 'lee@example.com', userId: 'v8', conversationId: t1.conversationId! }, { llm: wantsHuman() });
    await settle(t1.conversationId!);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toContain('visitor contact received');
    expect((await rows(t1.conversationId!)).filter((r) => r.kind === 'followup')).toHaveLength(0);
  });
});

describe('reliability', () => {
  it('a failing mail server never breaks the chat; the email is retried and then goes out', async () => {
    failNext = 1;
    const t = await chatTurn(tenantId, { message: 'human please', userId: 'v9' }, { llm: wantsHuman() });
    expect(t.action).toBe('escalate'); // the visitor is not affected
    const id = t.conversationId!;
    await settle(id);

    let row = (await rows(id))[0]!;
    expect(row.status).toBe('pending');
    expect(row.attempts).toBe(1);
    expect(row.lastError).toContain('smtp down');
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now()); // backing off
    expect(sent).toHaveLength(0);

    await prisma.notificationOutbox.update({ where: { id: row.id }, data: { nextAttemptAt: new Date() } });
    await settle(id);
    row = (await rows(id))[0]!;
    expect(row.status).toBe('sent');
    expect(sent).toHaveLength(1);
  });

  it('gives up after the last attempt and shows the failure on the conversation', async () => {
    failNext = 99;
    const t = await chatTurn(tenantId, { message: 'human please', userId: 'v10' }, { llm: wantsHuman() });
    const id = t.conversationId!;
    for (let i = 0; i < 5; i++) {
      await settle(id);
      await prisma.notificationOutbox.updateMany({ where: { conversationId: id, status: 'pending' }, data: { nextAttemptAt: new Date() } });
    }
    await settle(id);
    const row = (await rows(id))[0]!;
    expect(row).toMatchObject({ status: 'failed', attempts: 5 });
    expect((await getConversationForAgent(tenantId, id)).conversation.handoff).toMatchObject({ notifyStatus: 'failed' });

    failNext = 0;
    await resendHandoff(tenantId, id); // an operator retries
    await settle(id);
    expect(sent).toHaveLength(1);
    expect((await getConversationForAgent(tenantId, id)).conversation.handoff).toMatchObject({ notifyStatus: 'sent' });
  });

  it('fails immediately, without retries, when the tenant has no recipients, and can be resent once fixed', async () => {
    const t = await chatTurn(noRecipientsTenantId, { message: 'human please', userId: 'v11' }, { llm: wantsHuman() });
    const id = t.conversationId!;
    await settle(id);
    const row = (await rows(id))[0]!;
    expect(row).toMatchObject({ status: 'failed', attempts: 1 });
    expect(row.lastError).toContain('No escalation emails');

    await updateConfig(noRecipientsTenantId, { ...cfg, escalationEmails: ['fixed@acme-client.test'] });
    await resendHandoff(noRecipientsTenantId, id);
    await settle(id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toEqual(['fixed@acme-client.test']);
  });

  it('a conversation handed back and escalated again notifies again', async () => {
    const t1 = await chatTurn(tenantId, { message: 'human please', userId: 'v12' }, { llm: wantsHuman() });
    const id = t1.conversationId!;
    await settle(id);
    await setConversationStatus(tenantId, id, 'active');
    await chatTurn(tenantId, { message: 'human please, again', userId: 'v12', conversationId: id }, { llm: wantsHuman() });
    await settle(id);
    expect(mailsFor('Chat handed to your team')).toHaveLength(2);
  });
});

describe('auto-close', () => {
  it('closes escalated conversations idle for 7 days and leaves recent and active ones alone', async () => {
    const stale = (await chatTurn(tenantId, { message: 'human please', userId: 'v13' }, { llm: wantsHuman() })).conversationId!;
    const recent = (await chatTurn(tenantId, { message: 'human please', userId: 'v14' }, { llm: wantsHuman() })).conversationId!;
    await settle(stale);
    await settle(recent);
    await withTenant(tenantId, (tx) => tx.$executeRaw`UPDATE conversations SET updated_at = now() - interval '8 days' WHERE id = ${stale}::uuid`);
    await withTenant(tenantId, (tx) => tx.$executeRaw`UPDATE conversations SET updated_at = now() - interval '2 days' WHERE id = ${recent}::uuid`);

    expect(await closeIdleEscalations(7)).toBeGreaterThanOrEqual(1);
    const status = async (id: string) => (await getConversationForAgent(tenantId, id)).conversation.status;
    expect(await status(stale)).toBe('closed');
    expect(await status(recent)).toBe('escalated');
  });

  it('sending the notification email does not count as activity', async () => {
    const id = (await chatTurn(tenantId, { message: 'human please', userId: 'v15' }, { llm: wantsHuman() })).conversationId!;
    await settle(id);
    await withTenant(tenantId, (tx) => tx.$executeRaw`UPDATE conversations SET updated_at = now() - interval '8 days' WHERE id = ${id}::uuid`);
    await resendHandoff(tenantId, id);
    await settle(id);
    await closeIdleEscalations(7);
    expect((await getConversationForAgent(tenantId, id)).conversation.status).toBe('closed');
  });
});

describe('playground test chats', () => {
  it('never email the client automatically, but an operator can send one on purpose', async () => {
    const t = await chatTurn(tenantId, { message: 'human please', userId: TEST_USER_ID }, { llm: wantsHuman() });
    expect(t.action).toBe('escalate');
    await settle(t.conversationId!);
    expect(sent).toHaveLength(0);
    expect(await rows(t.conversationId!)).toHaveLength(0);

    await chatTurn(tenantId, { message: 'still there?', userId: TEST_USER_ID, conversationId: t.conversationId! }, { llm: wantsHuman() });
    await settle(t.conversationId!);
    expect(sent).toHaveLength(0);

    await resendHandoff(tenantId, t.conversationId!);
    await settle(t.conversationId!);
    expect(sent).toHaveLength(1);
  });
});

describe('one email, held until the visitor leaves their address', () => {
  const setWait = (minutes: number) => ((env as { CONTACT_WAIT_MINUTES: number }).CONTACT_WAIT_MINUTES = minutes);
  const subjects = () => sent.map((m) => m.subject);
  afterEach(() => setWait(0));

  it('sends nothing at hand-off, then exactly one email, with the address, as soon as the visitor submits it', async () => {
    setWait(10);
    const t = await chatTurn(tenantId, { message: 'human please', userId: 'h1' }, { llm: wantsHuman() });
    const id = t.conversationId!;
    expect(t.needsContact).toBe(true);
    await settle(id);

    expect(sent).toHaveLength(0); // held: the client is not emailed without the visitor's address
    const held = (await rows(id))[0]!;
    expect(held).toMatchObject({ kind: 'escalation', status: 'pending' });
    expect(held.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
    expect((await getConversationForAgent(tenantId, id)).conversation.handoff).toMatchObject({ notifyStatus: 'pending' });

    await setConversationContact(tenantId, id, 'h1', { email: 'pat@example.com', name: 'Pat' });
    await settle(id);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.replyTo).toBe('pat@example.com');
    expect(sent[0]!.subject).toContain('Chat handed to your team');
    expect(sent[0]!.subject).not.toContain('contact received');
    expect(sent[0]!.text).toContain('Pat');
    expect((await rows(id)).map((r) => [r.kind, r.status])).toEqual([['escalation', 'sent']]); // no separate contact email
  });

  it('what the visitor types while the email is held rides along in the same single email', async () => {
    setWait(10);
    const t1 = await chatTurn(tenantId, { message: 'human please', userId: 'h2' }, { llm: wantsHuman() });
    const id = t1.conversationId!;
    const say = (message: string) => chatTurn(tenantId, { message, userId: 'h2', conversationId: id }, { llm: wantsHuman() });
    await say('It is about order 7788');
    await say('you can reach me at robin@example.com');
    await settle(id);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.replyTo).toBe('robin@example.com');
    expect(sent[0]!.text).toContain('order 7788');
    expect((await rows(id)).map((r) => r.kind)).toEqual(['escalation']);
  });

  it('goes out at once when the address was already in the message that triggered the hand-off', async () => {
    setWait(10);
    const t = await chatTurn(tenantId, { message: 'human please, I am quinn@example.com', userId: 'h3' }, { llm: wantsHuman() });
    await settle(t.conversationId!);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.replyTo).toBe('quinn@example.com');
  });

  it('is sent anyway when the wait runs out, marked as having no address, and a later address gets its own short email', async () => {
    setWait(10);
    const t = await chatTurn(tenantId, { message: 'human please', userId: 'h4' }, { llm: wantsHuman() });
    const id = t.conversationId!;
    await settle(id);
    expect(sent).toHaveLength(0);

    await prisma.notificationOutbox.updateMany({ where: { conversationId: id, kind: 'escalation' }, data: { nextAttemptAt: new Date() } }); // the wait elapses
    await settle(id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.replyTo).toBeUndefined();
    expect(sent[0]!.text).toContain('has not left an email address yet');

    await setConversationContact(tenantId, id, 'h4', { email: 'late@example.com' });
    await settle(id);
    expect(subjects()).toHaveLength(2);
    expect(sent[1]!.subject).toContain('visitor contact received');
    expect(sent[1]!.replyTo).toBe('late@example.com');
  });

  it('an operator resend goes out immediately, without waiting for the visitor', async () => {
    setWait(10);
    const t = await chatTurn(tenantId, { message: 'human please', userId: 'h5' }, { llm: wantsHuman() });
    await settle(t.conversationId!);
    expect(sent).toHaveLength(0);
    await resendHandoff(tenantId, t.conversationId!);
    await settle(t.conversationId!);
    expect(sent.length).toBeGreaterThanOrEqual(1);
  });
});
