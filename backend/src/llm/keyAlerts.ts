import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { trySend } from '../auth/mail';
import { logger } from '../lib/logger';
import { button, esc, paragraph, shell } from '../notify/theme';
import { getCurrentConfig } from '../tenants/tenant.service';

/** Tells the tenant's admins (and its hand-off addresses) that their own Anthropic key stopped working. Best effort. */
export async function sendKeyProblemEmail(tenantId: string, reason: string): Promise<void> {
  try {
    const [tenant, admins, config] = await Promise.all([
      prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
      prisma.user.findMany({ where: { tenantId, role: 'tenant_admin', status: 'active' }, select: { email: true } }),
      getCurrentConfig(tenantId),
    ]);
    const to = [...new Set([...admins.map((a) => a.email), ...(config.escalationEmails ?? [])])];
    if (!tenant || to.length === 0) return;
    const link = `${env.PANEL_URL}/tenants/${tenantId}/settings`;
    const heading = 'Your Anthropic API key stopped working';
    const body = `${reason} Until it is fixed, new website chats for ${tenant.name} are handed to your team instead of being answered automatically.`;
    const action = 'Replace the key, or top up the account and press "Test key", in Settings.';
    await trySend({
      to,
      subject: `[${tenant.name}] Your Anthropic API key needs attention`,
      text: `${heading}\n\n${body}\n${action}\n\nSettings: ${link}\n`,
      html: shell({ heading, preheader: body, content: paragraph(esc(body)) + paragraph(esc(action)) + button('Open settings', link), footer: esc('You get this email once, when the key first fails.') }),
    });
  } catch (err) {
    logger.error({ err, tenantId }, 'could not send the key-problem email');
  }
}
