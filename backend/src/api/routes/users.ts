import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../../auth/audit';
import { createUserInput, createUser, deleteUser, listUsers, resendUserInvite, updateUser, updateUserInput } from '../../auth/users.service';

const userParam = z.object({ userId: z.string().uuid() });

/**
 * User management. Mounted twice, behind different guards (see admin.ts):
 *   platform  /admin/users               super admin: every user, any role, any tenant
 *   tenant    /admin/tenants/:id/users   super admin or tenant admin: that tenant's team
 * The service decides what the caller may do to which user; this layer only parses and records.
 */
export function usersRouter(opts: { scope: 'platform' | 'tenant' }) {
  const router = Router({ mergeParams: true });
  const tenantOf = (req: { params: Record<string, string | string[] | undefined> }) => (opts.scope === 'tenant' ? z.string().uuid().parse(req.params.id) : undefined);

  router.get('/', async (req, res) => {
    const tenantId = tenantOf(req) ?? z.string().uuid().optional().parse(req.query.tenantId ?? undefined);
    res.json(await listUsers(req.auth!, { tenantId }));
  });

  /** Invites by email. The response says whether the email went out; if not, it carries the link to pass on by hand. */
  router.post('/', async (req, res) => {
    const body = createUserInput.parse(req.body);
    const tenantId = tenantOf(req);
    const result = await createUser(req.auth!, tenantId ? { ...body, tenantId } : body);
    await audit(req, { action: 'user.invite', tenantId: result.user.tenantId, target: result.user.email, metadata: { role: result.user.role, emailSent: result.emailSent } });
    res.status(201).json(result);
  });

  router.patch('/:userId', async (req, res) => {
    const { userId } = userParam.parse(req.params);
    const patch = updateUserInput.parse(req.body);
    const user = await updateUser(req.auth!, userId, patch);
    await audit(req, { action: 'user.update', tenantId: user.tenantId, target: user.email, metadata: patch });
    res.json(user);
  });

  router.post('/:userId/resend-invite', async (req, res) => {
    const { userId } = userParam.parse(req.params);
    const result = await resendUserInvite(req.auth!, userId);
    await audit(req, { action: 'user.resend_invite', target: userId, metadata: { emailSent: result.emailSent } });
    res.json(result);
  });

  router.delete('/:userId', async (req, res) => {
    const { userId } = userParam.parse(req.params);
    const gone = await deleteUser(req.auth!, userId);
    await audit(req, { action: 'user.delete', tenantId: gone.tenantId, target: gone.email, metadata: { role: gone.role } });
    res.status(204).end();
  });

  return router;
}
