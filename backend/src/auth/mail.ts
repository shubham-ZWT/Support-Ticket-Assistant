import { logger } from '../lib/logger';
import { getMailer, type MailMessage } from '../notify/mailer';
import { button, esc, paragraph, shell } from '../notify/theme';

interface ActionMail {
  subject: string;
  heading: string;
  intro: string;
  buttonLabel: string;
  url: string;
  footer: string;
}

/** One call-to-action email (an invitation or a reset link) in the shared black-and-white layout. */
function actionEmail(to: string, m: ActionMail): MailMessage {
  const text = `${m.heading}\n\n${m.intro}\n\n${m.buttonLabel}: ${m.url}\n\n${m.footer}\n`;
  const html = shell({
    heading: m.heading,
    preheader: m.intro,
    content:
      paragraph(esc(m.intro)) +
      button(m.buttonLabel, m.url) +
      paragraph(`If the button does not work, paste this link into your browser:<br><span style="word-break:break-all;color:#0f0f12">${esc(m.url)}</span>`, { muted: true }),
    footer: esc(m.footer),
  });
  return { to: [to], subject: m.subject, text, html };
}

export function inviteEmail(opts: { to: string; name: string; workspace: string | null; invitedBy: string; url: string; hours: number }): MailMessage {
  const where = opts.workspace ? `the ${opts.workspace} support workspace` : 'the Support Assistant platform';
  return actionEmail(opts.to, {
    subject: `You have been invited to ${opts.workspace ?? 'Support Assistant'}`,
    heading: `You have been invited to ${opts.workspace ?? 'Support Assistant'}`,
    intro: `${opts.invitedBy} invited ${opts.name || 'you'} to ${where}. Choose a password to activate your account.`,
    buttonLabel: 'Set your password',
    url: opts.url,
    footer: `This link works once and expires in ${Math.round(opts.hours)} hours. If you were not expecting it, you can ignore this email.`,
  });
}

export function resetEmail(opts: { to: string; url: string }): MailMessage {
  return actionEmail(opts.to, {
    subject: 'Reset your Support Assistant password',
    heading: 'Reset your password',
    intro: 'We received a request to reset the password for this account. The button below lets you choose a new one.',
    buttonLabel: 'Choose a new password',
    url: opts.url,
    footer: 'This link works once and expires in 1 hour. If you did not ask for it, ignore this email: your password has not changed.',
  });
}

/** Sends one auth email. Returns whether it went out; never throws, and never logs the link. */
export async function trySend(message: MailMessage): Promise<boolean> {
  try {
    await getMailer().send(message);
    return true;
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'auth email was not sent');
    return false;
  }
}
