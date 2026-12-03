import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../../auth/audit';
import { acceptInvite, changePassword, getProfile, login, requestPasswordReset, resetPassword } from '../../auth/auth.service';
import { revokeSession } from '../../auth/session.service';
import { authenticate } from '../middleware/auth';
import { authLimit as credentialLimit } from '../middleware/rateLimit';

const meta = (req: { clientIp?: string; header(name: string): string | undefined }) => ({ ip: req.clientIp ?? null, userAgent: req.header('user-agent') ?? null });
const password = z.string().min(1).max(200);

/** Mounted at /auth. Only `me`, `logout` and `change-password` need a session. */
export const authRouter = Router();

authRouter.post('/login', credentialLimit, async (req, res) => {
  const { email, password: pw } = z.object({ email: z.string().trim().max(254), password }).parse(req.body);
  try {
    const result = await login(email, pw, meta(req));
    await audit(req, { action: 'auth.login', tenantId: result.user.tenantId, target: result.user.email }, { userId: result.user.id, email: result.user.email });
    res.json({ token: result.token, expiresAt: result.expiresAt, user: result.user });
  } catch (err) {
    await audit(req, { action: 'auth.login_failed', target: email.toLowerCase().slice(0, 254) });
    throw err;
  }
});

authRouter.post('/accept-invite', credentialLimit, async (req, res) => {
  const body = z.object({ token: z.string().min(10).max(200), password, name: z.string().trim().max(100).optional() }).parse(req.body);
  const result = await acceptInvite(body.token, body.password, body.name, meta(req));
  await audit(req, { action: 'auth.accept_invite', tenantId: result.user.tenantId, target: result.user.email }, { userId: result.user.id, email: result.user.email });
  res.json({ token: result.token, expiresAt: result.expiresAt, user: result.user });
});

/** Always 202, whether or not the address has an account. */
authRouter.post('/forgot-password', credentialLimit, async (req, res) => {
  const { email } = z.object({ email: z.string().trim().max(254) }).parse(req.body);
  await requestPasswordReset(email);
  res.status(202).json({ ok: true });
});

authRouter.post('/reset-password', credentialLimit, async (req, res) => {
  const body = z.object({ token: z.string().min(10).max(200), password }).parse(req.body);
  const user = await resetPassword(body.token, body.password);
  await audit(req, { action: 'auth.reset_password', tenantId: user.tenantId, target: user.email }, { userId: user.id, email: user.email });
  res.json({ ok: true });
});

authRouter.get('/me', authenticate, async (req, res) => {
  res.json(await getProfile(req.auth!.userId));
});

authRouter.post('/logout', authenticate, async (req, res) => {
  await revokeSession(req.auth!.sessionId);
  res.status(204).end();
});

authRouter.post('/change-password', authenticate, credentialLimit, async (req, res) => {
  const body = z.object({ currentPassword: password, newPassword: password }).parse(req.body);
  await changePassword(req.auth!.userId, req.auth!.sessionId, body.currentPassword, body.newPassword);
  await audit(req, { action: 'auth.change_password', tenantId: req.auth!.tenantId });
  res.status(204).end();
});
