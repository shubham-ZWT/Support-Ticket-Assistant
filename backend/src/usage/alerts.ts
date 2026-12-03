import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { trySend } from '../auth/mail';
import { logger } from '../lib/logger';
import type { MailMessage } from '../notify/mailer';
import { button, esc, paragraph, shell } from '../notify/theme';
import { getCurrentConfig } from '../tenants/tenant.service';
import { nextMonthStart } from './period';
import { microsToUsd } from './pricing';

const usd = (micros: number) => `$${microsToUsd(micros).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDate = (d: Date) => d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });

interface AlertInput {
  kind: 'warn' | 'full';
  tenantId: string;
  tenantName: string;
  spentMicros: number;
  limitMicros: number;
  pct: number;
}

/** For the platform operator: the real numbers. */
export function operatorAlertEmail(a: AlertInput, to: string[]): MailMessage {
  const link = `${env.PANEL_URL}/tenants/${a.tenantId}/usage`;
  const reached = a.kind === 'full';
  const heading = reached ? `${a.tenantName} reached its AI budget` : `${a.tenantName} is at ${Math.floor(a.pct)}% of its AI budget`;
  const body = `${a.tenantName} has used ${usd(a.spentMicros)} of its ${usd(a.limitMicros)} monthly budget (${Math.floor(a.pct)}%).`;
  const action = reached ? 'The assistant is paused for this tenant: new chats go straight to its team until the budget resets or you raise it.' : 'Nothing has changed yet. At 100% the assistant pauses for this tenant and chats go to its team.';
  return {
    to,
    subject: `[${a.tenantName}] ${reached ? 'AI budget reached' : `AI budget at ${Math.floor(a.pct)}%`}`,
    text: `${heading}\n\n${body}\n${action}\n\nUsage: ${link}\n`,
    html: shell({ heading, preheader: body, content: paragraph(esc(body)) + paragraph(esc(action)) + button('Open usage', link), footer: esc('Budgets reset on the 1st of each month (UTC).') }),
  };
}

/** For the tenant's own team: percentages only, never dollar amounts. */
export function tenantAlertEmail(a: AlertInput, to: string[]): MailMessage {
  const reached = a.kind === 'full';
  const resets = fmtDate(nextMonthStart());
  const heading = reached ? 'The AI assistant is paused for this month' : `The AI assistant has used ${Math.floor(a.pct)}% of this month's allowance`;
  const body = reached
    ? `${a.tenantName} has used its full monthly allowance for the AI assistant. Until ${resets}, new website chats go straight to your team instead of being answered automatically.`
    : `${a.tenantName} has used ${Math.floor(a.pct)}% of this month's allowance for the AI assistant. When it reaches 100%, new website chats will go straight to your team until ${resets}.`;
  const link = `${env.PANEL_URL}/tenants/${a.tenantId}/usage`;
  return {
    to,
    subject: `[${a.tenantName}] ${reached ? 'AI assistant paused until next month' : `AI assistant at ${Math.floor(a.pct)}% of this month's allowance`}`,
    text: `${heading}\n\n${body}\n\nUsage: ${link}\n`,
    html: shell({ heading, preheader: body, content: paragraph(esc(body)) + button('See usage', link), footer: esc('The allowance resets on the 1st of each month. Contact us if you need more.') }),
  };
}

/** Tells the operator and the tenant's team. Best effort: a failed email is logged and never blocks a customer reply. */
export async function sendBudgetAlert(a: AlertInput): Promise<void> {
  try {
    const [operators, config] = await Promise.all([
      prisma.user.findMany({ where: { role: 'super_admin', status: 'active' }, select: { email: true } }),
      getCurrentConfig(a.tenantId),
    ]);
    const operatorTo = operators.map((o) => o.email);
    const tenantTo = config.escalationEmails ?? [];
    if (operatorTo.length) await trySend(operatorAlertEmail(a, operatorTo));
    if (tenantTo.length) await trySend(tenantAlertEmail(a, tenantTo));
    logger.warn({ tenantId: a.tenantId, kind: a.kind, pct: Math.floor(a.pct) }, 'tenant AI budget alert');
  } catch (err) {
    logger.error({ err, tenantId: a.tenantId }, 'budget alert failed');
  }
}
