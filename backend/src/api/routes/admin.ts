import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { audit, listAudit } from '../../auth/audit';
import { AGENT_VISIBLE_STATUSES, CONVERSATION_WORKERS, TENANT_MANAGERS } from '../../auth/permissions';
import { addAgentReply, chatTurn, conversationStatus, getConversationForAgent, listConversations, resendHandoff, setConversationStatus, TEST_USER_ID } from '../../chat/conversation';
import { listGaps, setGapStatus } from '../../chat/gaps';
import { env } from '../../config/env';
import { setBudget, spendOverview } from '../../usage/budget';
import { modelsInUse } from '../../usage/models';
import { RANGE_KEYS, usageReport, withoutConversationMoney, withoutMoney } from '../../usage/report';
import { badRequest, forbidden, notFound } from '../../lib/errors';
import { createApiKeyInput, createTenantInput, tenantConfigInput, updateApiKeyInput, widgetConfigInput } from '../../tenants/config.schema';
import * as tenants from '../../tenants/tenant.service';
import * as llmKey from '../../llm/tenantKey';
import { requireRole, tenantScope } from '../middleware/auth';
import { heavyLimit } from '../middleware/rateLimit';
import { LOGO_MAX_BYTES } from '../../storage/logoStorage';
import { kbRouter } from './kb';
import { usersRouter } from './users';

const idParam = z.object({ id: z.string().uuid() });
const keyParams = z.object({ id: z.string().uuid(), keyId: z.string().uuid() });

/**
 * Everything here is behind `authenticate` (see app.ts), so `req.auth` is always set. Access is decided per route:
 *   platform   super_admin only
 *   manage     super_admin + tenant_admin (configuration, knowledge base, keys, playground, team)
 *   converse   all three roles (agents are limited to conversations a person has to handle)
 * Routes under /tenants/:id also pass `tenantScope`: anyone but a super admin can only reach their own tenant.
 */
const platform = requireRole('super_admin');
const manage = requireRole(...TENANT_MANAGERS);
const converse = requireRole(...CONVERSATION_WORKERS);

export const adminRouter = Router();

// ---- platform: users across tenants ---------------------------------------
adminRouter.use('/users', platform, usersRouter({ scope: 'platform' }));

// ---- platform: spend across tenants -----------------------------------------
adminRouter.get('/usage-overview', platform, async (_req, res) => {
  res.json(await spendOverview());
});

// ---- platform: audit log -------------------------------------------------
adminRouter.get('/audit', platform, async (req, res) => {
  const q = z.object({ tenantId: z.string().uuid().optional(), page: z.coerce.number().int().min(1).optional(), pageSize: z.coerce.number().int().min(1).max(100).optional() }).parse(req.query);
  res.json(await listAudit(q));
});

// ---- platform: tenants ----------------------------------------------------
adminRouter.post('/tenants', platform, async (req, res) => {
  const input = createTenantInput.parse(req.body);
  const created = await tenants.createTenant(input);
  await audit(req, { action: 'tenant.create', tenantId: created.tenant.id, target: created.tenant.slug });
  res.status(201).json(created);
});

adminRouter.get('/tenants', platform, async (_req, res) => {
  res.json(await tenants.listTenants());
});

// Every route below is for one tenant: same-tenant check first, then the per-route role.
adminRouter.use('/tenants/:id', tenantScope);

/** Irreversibly deletes the tenant and all of its data. The body must repeat the tenant's slug: `{ "confirm": "<slug>" }`. */
adminRouter.delete('/tenants/:id', platform, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { confirm } = z.object({ confirm: z.string() }).parse(req.body ?? {});
  const gone = await tenants.deleteTenant(id, confirm);
  await audit(req, { action: 'tenant.delete', tenantId: id, target: gone.slug });
  res.status(204).end();
});

/** Suspend or reactivate. Suspending signs the tenant's people out at their next request and stops its widget keys. */
adminRouter.patch('/tenants/:id', platform, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { status } = z.object({ status: z.enum(['active', 'suspended']) }).parse(req.body);
  const tenant = await tenants.setTenantStatus(id, status);
  await audit(req, { action: status === 'suspended' ? 'tenant.suspend' : 'tenant.reactivate', tenantId: id, target: tenant.slug });
  res.json(tenant);
});

adminRouter.get('/tenants/:id', converse, async (req, res) => {
  const { id } = idParam.parse(req.params);
  // Agents get the tenant's identity (for the header) but not its configuration.
  const tenant = await tenants.getTenant(id);
  res.json(req.auth!.role === 'agent' ? { tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug } } : { tenant, config: await tenants.getCurrentConfig(id) });
});

// ---- manage: team, knowledge base, configuration ---------------------------
adminRouter.use('/tenants/:id/users', manage, usersRouter({ scope: 'tenant' }));
adminRouter.use('/tenants/:id/kb', manage, kbRouter);

adminRouter.get('/tenants/:id/config', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await tenants.getCurrentConfig(id));
});

adminRouter.get('/tenants/:id/config/versions', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await tenants.listConfigVersions(id));
});

adminRouter.put('/tenants/:id/config', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const config = await tenants.updateConfig(id, tenantConfigInput.parse(req.body));
  await audit(req, { action: 'config.update', tenantId: id, metadata: { version: config.version } });
  res.json(config);
});

adminRouter.get('/tenants/:id/api-keys', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await tenants.listApiKeys(id));
});

adminRouter.post('/tenants/:id/api-keys', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const input = createApiKeyInput.parse(req.body);
  const key = await tenants.createApiKey(id, input);
  await audit(req, { action: 'api_key.create', tenantId: id, metadata: { name: input.name, kind: input.kind } });
  res.status(201).json(key);
});

adminRouter.patch('/tenants/:id/api-keys/:keyId', manage, async (req, res) => {
  const { id, keyId } = keyParams.parse(req.params);
  await tenants.updateApiKey(id, keyId, updateApiKeyInput.parse(req.body));
  await audit(req, { action: 'api_key.update', tenantId: id, target: keyId });
  res.status(204).end();
});

adminRouter.delete('/tenants/:id/api-keys/:keyId', manage, async (req, res) => {
  const { id, keyId } = keyParams.parse(req.params);
  await tenants.revokeApiKey(id, keyId);
  await audit(req, { action: 'api_key.revoke', tenantId: id, target: keyId });
  res.status(204).end();
});

adminRouter.get('/tenants/:id/widget-config', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  await tenants.getTenant(id);
  res.json(tenants.presentWidgetConfig(await tenants.getWidgetConfig(id)));
});

adminRouter.put('/tenants/:id/widget-config', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(tenants.presentWidgetConfig(await tenants.saveWidgetConfig(id, widgetConfigInput.parse(req.body))));
});

const logoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: LOGO_MAX_BYTES, files: 1 } });

/** Replaces the widget logo. Multipart field "logo": PNG, JPG or WebP, up to 200 KB. */
adminRouter.post('/tenants/:id/widget-logo', manage, heavyLimit, logoUpload.single('logo'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  if (!req.file) throw badRequest('Attach the image as form field "logo".');
  const result = await tenants.saveWidgetLogo(id, req.file.buffer);
  await audit(req, { action: 'widget_logo.set', tenantId: id });
  res.json(result);
});

adminRouter.delete('/tenants/:id/widget-logo', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  await tenants.removeWidgetLogo(id);
  await audit(req, { action: 'widget_logo.remove', tenantId: id });
  res.status(204).end();
});

// ---- the tenant's own Anthropic key ------------------------------------------------------------
// The key itself is write-only: it is accepted here and never returned by any route, only a masked form and its status.
const llmKeyBody = z.object({ apiKey: z.string().min(1).max(400) });
const llmKeyBackupBody = z.object({ useBackupKey: z.boolean() });

adminRouter.get('/tenants/:id/llm-key', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  await tenants.getTenant(id);
  res.json(await llmKey.getKeyStatus(id));
});

adminRouter.put('/tenants/:id/llm-key', manage, heavyLimit, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { apiKey } = llmKeyBody.parse(req.body);
  const status = await llmKey.saveKey(id, apiKey, req.auth!.userId);
  await audit(req, { action: 'llm_key.set', tenantId: id }); // never the key
  res.json(status);
});

adminRouter.patch('/tenants/:id/llm-key', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { useBackupKey } = llmKeyBackupBody.parse(req.body);
  const status = await llmKey.setBackup(id, useBackupKey);
  await audit(req, { action: 'llm_key.backup', tenantId: id, target: String(useBackupKey) });
  res.json(status);
});

adminRouter.post('/tenants/:id/llm-key/test', manage, heavyLimit, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await llmKey.testKey(id));
});

adminRouter.delete('/tenants/:id/llm-key', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  await llmKey.removeKey(id);
  await audit(req, { action: 'llm_key.remove', tenantId: id });
  res.status(204).end();
});

/** Where customers load the widget and call the API from (PUBLIC_BASE_URL), for the install snippet. */
adminRouter.get('/tenants/:id/embed-info', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  await tenants.getTenant(id);
  res.json({ baseUrl: env.PUBLIC_BASE_URL, scriptUrl: `${env.PUBLIC_BASE_URL}/widget.js` });
});

/**
 * Usage: customer messages, tokens, cost per model and purpose, and the monthly budget. The Playground is reported on
 * its own line, never as customer traffic. A tenant's own team sees no dollar amounts (see withoutMoney).
 */
adminRouter.get('/tenants/:id/usage', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { range } = z.object({ range: z.enum(RANGE_KEYS as [string, ...string[]]).default('14d') }).parse(req.query);
  const report = await usageReport(id, range as (typeof RANGE_KEYS)[number]);
  res.json(req.auth!.role === 'super_admin' ? report : withoutMoney(report));
});

/** The monthly spend limit for one tenant. Only the platform operator sets it: it is the operator's margin. */
adminRouter.put('/tenants/:id/budget', platform, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = z.object({ monthlyUsd: z.number().positive().max(1_000_000).nullable(), alertPct: z.number().int().min(1).max(100).optional() }).parse(req.body);
  const status = await setBudget(id, body);
  await audit(req, { action: 'budget.set', tenantId: id, metadata: { monthlyUsd: body.monthlyUsd, alertPct: body.alertPct ?? null } });
  res.json(status);
});

/** The models this tenant runs on. Read-only: the platform chooses them. */
adminRouter.get('/tenants/:id/models', manage, async (_req, res) => {
  res.json(modelsInUse());
});

/**
 * Full pipeline with everything visible: triage, draft, guardrail results, retrieval, token usage, timings.
 * Pass `conversation_id` (returned by the previous call) to test multi-turn behaviour.
 */
adminRouter.post('/tenants/:id/chat', manage, heavyLimit, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const body = z.object({ message: z.string().max(10_000), conversation_id: z.string().uuid().optional() }).parse(req.body);
  await tenants.getTenant(id);
  // Test conversations are tagged so they are easy to tell apart from real customers.
  res.json(await chatTurn(id, { message: body.message, conversationId: body.conversation_id, userId: TEST_USER_ID }, { includeDebug: true }));
});

// ---- converse: conversations ------------------------------------------------
const convStatus = z.enum(['active', 'escalated', 'closed']);
const convParams = z.object({ id: z.string().uuid(), convId: z.string().uuid() });
const isAgent = (req: { auth?: { role: string } }) => req.auth?.role === 'agent';

/** Agents work only conversations that need a person; a chat still with the assistant is invisible to them (404). */
async function assertVisible(req: Parameters<typeof isAgent>[0], tenantId: string, convId: string) {
  if (!isAgent(req)) return;
  const status = await conversationStatus(tenantId, convId);
  if (!(AGENT_VISIBLE_STATUSES as readonly string[]).includes(status)) throw notFound('Conversation not found');
}

adminRouter.get('/tenants/:id/conversations', converse, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const status = convStatus.optional().parse(req.query.status ?? undefined);
  if (isAgent(req)) {
    if (status && !(AGENT_VISIBLE_STATUSES as readonly string[]).includes(status)) throw forbidden('Your role cannot see these conversations.');
    // Agents handle conversations; what they cost is not their concern.
    res.json((await listConversations(id, { status: status ?? 'escalated' })).map((c) => ({ ...c, usage: null })));
    return;
  }
  const list = await listConversations(id, { status });
  res.json(req.auth!.role === 'super_admin' ? list : list.map(withoutConversationMoney));
});

adminRouter.get('/tenants/:id/conversations/:convId', converse, async (req, res) => {
  const { id, convId } = convParams.parse(req.params);
  await assertVisible(req, id, convId);
  const detail = await getConversationForAgent(id, convId);
  if (!isAgent(req)) {
    res.json(req.auth!.role === 'super_admin' ? detail : withoutConversationMoney(detail));
    return;
  }
  // Agents see the conversation, not the assistant's internals, the delivery log or what it cost.
  res.json({ ...detail, usage: null, notifications: [], messages: detail.messages.map((m) => ({ ...m, retrieval: null })) });
});

/** A human agent replies inside the conversation. */
adminRouter.post('/tenants/:id/conversations/:convId/agent-reply', converse, async (req, res) => {
  const { id, convId } = convParams.parse(req.params);
  const { content } = z.object({ content: z.string().trim().min(1).max(5000) }).parse(req.body);
  await assertVisible(req, id, convId);
  res.status(201).json(await addAgentReply(id, convId, content, req.auth!.userId));
});

/** Sends the hand-off email to the client again (after fixing their address, or a failed send). */
adminRouter.post('/tenants/:id/conversations/:convId/resend-handoff', manage, async (req, res) => {
  const { id, convId } = convParams.parse(req.params);
  await resendHandoff(id, convId);
  res.status(202).end();
});

/** `active` returns the conversation to the assistant; `closed` ends it. */
adminRouter.patch('/tenants/:id/conversations/:convId', converse, async (req, res) => {
  const { id, convId } = convParams.parse(req.params);
  const { status } = z.object({ status: z.enum(['active', 'closed']) }).parse(req.body);
  await assertVisible(req, id, convId);
  await setConversationStatus(id, convId, status);
  res.status(204).end();
});

// ---- manage: knowledge gaps -------------------------------------------------
/** Questions the KB could not answer, most frequent first (weekly review). */
adminRouter.get('/tenants/:id/gaps', manage, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const status = z.enum(['open', 'resolved', 'ignored']).default('open').parse(req.query.status ?? undefined);
  res.json(await listGaps(id, status));
});

adminRouter.patch('/tenants/:id/gaps/:gapId', manage, async (req, res) => {
  const { id, gapId } = z.object({ id: z.string().uuid(), gapId: z.string().uuid() }).parse(req.params);
  const { status } = z.object({ status: z.enum(['open', 'resolved', 'ignored']) }).parse(req.body);
  await setGapStatus(id, gapId, status);
  res.status(204).end();
});
