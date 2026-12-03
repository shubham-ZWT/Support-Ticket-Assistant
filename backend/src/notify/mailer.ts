import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../config/env';

export interface MailMessage {
  to: string[];
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
  messageId?: string;
  inReplyTo?: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

/** Raised when SMTP credentials are missing. Retrying cannot help, so the outbox marks the notification failed at once. */
export class MailNotConfigured extends Error {
  constructor() {
    super('Email is not configured: set SMTP_USER and SMTP_PASS in the backend environment');
  }
}

let transport: Transporter | null = null;
let override: Mailer | null = null;

/** Tests inject a fake; pass null to restore the SMTP mailer. */
export function setMailer(mailer: Mailer | null) {
  override = mailer;
}

/** The address mail is sent from, e.g. for building Message-IDs. */
export function fromAddress(): string | undefined {
  return env.MAIL_FROM ?? env.SMTP_USER;
}

export function getMailer(): Mailer {
  if (override) return override;
  // A test run must never send real mail, even when the developer's .env has working SMTP credentials.
  if (process.env.VITEST) throw new MailNotConfigured();
  if (!env.SMTP_USER || !env.SMTP_PASS) throw new MailNotConfigured();
  transport ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465, // 465 is implicit TLS, 587 upgrades with STARTTLS
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    connectionTimeout: 10_000,
    socketTimeout: 20_000,
  });
  const t = transport;
  return {
    async send(m) {
      await t.sendMail({
        from: env.MAIL_FROM ?? env.SMTP_USER,
        to: m.to,
        subject: m.subject,
        text: m.text,
        html: m.html,
        replyTo: m.replyTo,
        messageId: m.messageId,
        inReplyTo: m.inReplyTo,
        references: m.inReplyTo,
      });
    },
  };
}
