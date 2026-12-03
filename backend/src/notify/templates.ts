import type { MailMessage } from './mailer';
import { esc, mail, panel, paragraph, shell } from './theme';

export const REASON_LABELS: Record<string, string> = {
  sensitive_topic: 'Sensitive topic',
  customer_requested_human: 'Visitor asked for a person',
  no_kb_coverage: 'Not covered by the knowledge base',
  kb_does_not_answer: 'Knowledge base does not answer this',
  failed_grounding: 'Draft failed the grounding checks',
  low_confidence: 'Low confidence',
  model_requested_human: 'Needs a person to act',
  model_refusal: 'Assistant declined to answer',
  llm_unavailable: 'AI service unavailable',
  retrieval_unavailable: 'Search unavailable',
  budget_exhausted: 'Monthly AI budget reached',
};
export const reasonLabel = (r: string) => REASON_LABELS[r] ?? r;

export interface TranscriptLine {
  who: 'Visitor' | 'Assistant' | 'Team';
  text: string;
  at: Date;
}

export interface NotifyContext {
  kind: 'escalation' | 'contact' | 'followup';
  tenantName: string;
  conversationId: string;
  recipients: string[];
  contactEmail: string | null;
  contactName: string | null;
  reason: string | null;
  summary: string;
  draft: string | null;
  /** escalation: the whole conversation. followup: only what the visitor wrote since the last email. */
  transcript: TranscriptLine[];
  /** Message-ID of the first email in this thread, so later emails group with it. */
  threadId: string;
}

const short = (id: string) => id.slice(0, 8);
const stamp = (d: Date) => d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';

const HOW_TO_REPLY = (ctx: NotifyContext) =>
  ctx.contactEmail
    ? `Reply to this email to answer the visitor directly. Your reply goes to ${ctx.contactEmail}.`
    : 'The visitor has not left an email address yet, so you cannot reply to them. If they add one you will get a follow-up email.';

export function buildEmail(ctx: NotifyContext): MailMessage {
  const ref = `#${short(ctx.conversationId)}`;
  const subject =
    ctx.kind === 'escalation'
      ? `[${ctx.tenantName}] Chat handed to your team ${ref}: ${reasonLabel(ctx.reason ?? 'unknown')}`
      : ctx.kind === 'contact'
        ? `Re: [${ctx.tenantName}] Chat handed to your team ${ref}: visitor contact received`
        : `Re: [${ctx.tenantName}] Chat handed to your team ${ref}: new message from the visitor`;

  const intro =
    ctx.kind === 'escalation'
      ? 'A visitor on your website chat needs a person to take over. Our assistant could not resolve this on its own.'
      : ctx.kind === 'contact'
        ? 'The visitor has now left their contact details.'
        : 'The visitor sent more messages after the handover.';

  const visitor = [ctx.contactName, ctx.contactEmail].filter(Boolean).join(' · ') || 'Not provided yet';
  const lines = ctx.transcript.map((l) => `[${stamp(l.at)}] ${l.who}: ${l.text}`);

  const text = [
    intro,
    '',
    `Visitor: ${visitor}`,
    ...(ctx.kind === 'escalation' ? [`Why it was handed over: ${reasonLabel(ctx.reason ?? 'unknown')}`] : []),
    '',
    HOW_TO_REPLY(ctx),
    ...(ctx.kind === 'escalation' && ctx.summary ? ['', 'Summary', ctx.summary] : []),
    ...(ctx.kind === 'escalation' && ctx.draft ? ['', 'Suggested reply (drafted by the assistant, not sent; check it before using)', ctx.draft] : []),
    ...(lines.length ? ['', ctx.kind === 'escalation' ? 'Conversation' : 'New messages', ...lines] : []),
    '',
    `Reference: ${ctx.conversationId}`,
  ].join('\n');

  const F = "Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const row = (label: string, value: string) =>
    `<tr><td style="padding:3px 16px 3px 0;color:${mail.muted};font:13.5px/1.5 ${F};white-space:nowrap;vertical-align:top">${esc(label)}</td><td style="padding:3px 0;color:${mail.ink};font:600 14.5px/1.5 ${F}">${value}</td></tr>`;
  const heading =
    ctx.kind === 'escalation' ? 'A chat was handed to your team' : ctx.kind === 'contact' ? 'The visitor left their contact details' : 'The visitor sent more messages';
  // Who spoke is shown by weight and tone, not colour: visitor in solid ink, our assistant muted, your team underlined.
  const who = {
    Visitor: `font:700 12px/1 ${F};letter-spacing:.06em;text-transform:uppercase;color:${mail.ink}`,
    Assistant: `font:700 12px/1 ${F};letter-spacing:.06em;text-transform:uppercase;color:${mail.muted}`,
    Team: `font:700 12px/1 ${F};letter-spacing:.06em;text-transform:uppercase;color:${mail.ink};border-bottom:2px solid ${mail.ink};padding-bottom:1px`,
  } as const;

  const transcriptHtml = lines.length
    ? `<div style="margin:26px 0 0"><div style="font:600 12px/1 ${F};letter-spacing:.06em;text-transform:uppercase;color:${mail.muted};margin:0 0 6px">${ctx.kind === 'escalation' ? 'Conversation' : 'New messages'}</div>` +
      ctx.transcript
        .map(
          (l) =>
            `<div style="padding:12px 0;border-top:1px solid ${mail.border}"><span style="${who[l.who]}">${l.who}</span> <span style="color:${mail.muted};font:12px/1 ${F};margin-left:6px">${esc(stamp(l.at))}</span><div style="white-space:pre-wrap;margin-top:6px;font:14.5px/1.55 ${F};color:${mail.text}">${esc(l.text)}</div></div>`,
        )
        .join('') +
      '</div>'
    : '';

  const html = shell({
    heading,
    preheader: intro,
    content:
      paragraph(esc(intro)) +
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 4px">${row('Visitor', esc(visitor))}${ctx.kind === 'escalation' ? row('Why', esc(reasonLabel(ctx.reason ?? 'unknown'))) : ''}</table>` +
      panel('How to reply', esc(HOW_TO_REPLY(ctx))) +
      (ctx.kind === 'escalation' && ctx.summary ? panel('Summary', esc(ctx.summary)) : '') +
      (ctx.kind === 'escalation' && ctx.draft ? panel('Suggested reply (drafted by the assistant, not sent; check it before using)', esc(ctx.draft)) : '') +
      transcriptHtml,
    footer: `${esc(ctx.tenantName)} · Reference ${esc(ctx.conversationId)}`,
  });

  return {
    to: ctx.recipients,
    subject,
    text,
    html,
    replyTo: ctx.contactEmail ?? undefined,
    messageId: ctx.kind === 'escalation' ? ctx.threadId : undefined,
    inReplyTo: ctx.kind === 'escalation' ? undefined : ctx.threadId,
  };
}
