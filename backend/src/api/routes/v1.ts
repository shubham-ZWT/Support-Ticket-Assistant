import { forCustomer } from '../../chat/links';
import { Router } from 'express';
import { z } from 'zod';
import { chatTurn, getConversationForCustomer, setConversationContact } from '../../chat/conversation';
import { badRequest, HttpError } from '../../lib/errors';
import { consumeDailyMessage, getCurrentConfig, getWidgetConfig, presentWidgetConfig } from '../../tenants/tenant.service';
import { perKeyRateLimit, requireTenantKey } from '../middleware/auth';

/** Public, tenant-keyed API used by the embeddable widget and by customers' own servers. */
export const v1Router = Router();

/** Browser keys are visible to everyone, so keep what they can send small. */
const BROWSER_MESSAGE_MAX = 2000;

v1Router.use(requireTenantKey);

/** Lets a client verify its key and see which tenant settings are active (no secrets). */
v1Router.get('/whoami', async (req, res) => {
  const config = await getCurrentConfig(req.tenantId!);
  res.json({ tenantId: req.tenantId, configVersion: config.version, language: config.language });
});

/**
 * Appearance and copy for the widget. Cacheable: it is fetched on every page view of every customer site,
 * so a short shared cache keeps it off the database. Express adds an ETag, so revalidation is a cheap 304.
 */
v1Router.get('/widget-config', async (req, res) => {
  const w = presentWidgetConfig(await getWidgetConfig(req.tenantId!));
  const config = await getCurrentConfig(req.tenantId!);
  res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
  res.set('Vary', 'Origin, x-api-key');
  res.json({
    title: w.title,
    subtitle: w.subtitle,
    greeting: w.greeting,
    placeholder: w.placeholder,
    primaryColor: w.primaryColor,
    position: w.position,
    theme: w.theme,
    suggestedQuestions: w.suggestedQuestions,
    showBranding: w.showBranding,
    launcherLabel: w.launcherLabel,
    launcherIcon: w.launcherIcon,
    logoUrl: w.logoUrl,
    language: config.language,
  });
});

const chatBody = z.object({
  message: z.string().max(10_000),
  conversation_id: z.string().uuid().optional(),
  user_id: z.string().min(1).max(200).optional(),
});

/**
 * Customer-facing chat. Omit `conversation_id` to start a conversation; send it back on every later message.
 * If `user_id` was given when the conversation started, it must be sent again: that is what stops one
 * customer from reading or continuing another's conversation. (The widget sends a random per-browser id.)
 * The response deliberately omits triage, drafts and guardrail internals: those are for agents, not customers.
 *
 * The reply is returned whole rather than streamed: it only leaves the server after the grounding and
 * safety checks have passed, and streaming earlier would show text that might still be rejected.
 */
v1Router.post('/chat', perKeyRateLimit, async (req, res) => {
  const body = chatBody.parse(req.body);
  if (req.apiKey!.kind === 'publishable' && body.message.length > BROWSER_MESSAGE_MAX) {
    throw badRequest(`Messages are limited to ${BROWSER_MESSAGE_MAX} characters`);
  }
  if (!(await consumeDailyMessage(req.apiKey!.id, req.apiKey!.dailyMessageCap))) {
    throw new HttpError(429, 'This chat has reached its daily message limit. Please try again tomorrow.', 'quota_exceeded');
  }
  const r = await chatTurn(req.tenantId!, { message: body.message, conversationId: body.conversation_id, userId: body.user_id });
  res.json({
    conversation_id: r.conversationId,
    action: r.action,
    reply: r.reply,
    citations: r.citations.map((c) => ({ document: c.documentTitle, section: c.section, quote: c.quote })),
    // Pages to link under the reply, tagged so the site owner can see the visits in their analytics.
    sources: forCustomer(r.links).sources,
    suggestions: forCustomer(r.links).suggestions,
    escalated: r.action === 'escalate' || r.action === 'handoff',
    // True when the visitor was handed to a person but we cannot reach them yet: show an email field.
    needs_contact: r.needsContact,
  });
});

const contactBody = z.object({
  user_id: z.string().min(1).max(200).optional(),
  email: z.string().trim().min(3).max(254),
  name: z.string().trim().max(100).optional(),
});

/**
 * After a hand-off the visitor says how the client's team can reach them. Counts against the key's rate limit,
 * and the visitor must present the same user_id the conversation started with.
 */
v1Router.post('/conversations/:id/contact', perKeyRateLimit, async (req, res) => {
  const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
  const body = contactBody.parse(req.body);
  await setConversationContact(req.tenantId!, id, body.user_id, { email: body.email, name: body.name });
  res.status(204).end();
});

/** Used by the widget to pick up a human agent's replies after an escalation. */
v1Router.get('/conversations/:id', perKeyRateLimit, async (req, res) => {
  const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
  const userId = z.string().min(1).max(200).optional().parse(req.query.user_id ?? undefined);
  res.set('Cache-Control', 'no-store');
  res.json(await getConversationForCustomer(req.tenantId!, id, userId));
});
