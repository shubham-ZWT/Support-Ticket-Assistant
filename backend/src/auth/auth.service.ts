import { randomBytes } from 'node:crypto';
import type { User } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { sha256 } from '../lib/crypto';
import { badRequest, HttpError, unauthorized } from '../lib/errors';
import { inviteEmail, resetEmail, trySend } from './mail';
import { assertStrongPassword, hashPassword, verifyPassword } from './password';
import { createSession, revokeUserSessions } from './session.service';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const RESET_TTL_MS = HOUR;
/** One message for every reason a sign-in can fail before the password is proven, so it cannot be used to probe accounts. */
const BAD_LOGIN = 'Incorrect email or password.';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: string;
  tenantId: string | null;
  status: string;
  lastLoginAt: Date | null;
  createdAt: Date;
}

export const toPublicUser = (u: User): PublicUser => ({
  id: u.id, email: u.email, name: u.name, role: u.role, tenantId: u.tenantId, status: u.status, lastLoginAt: u.lastLoginAt, createdAt: u.createdAt,
});

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

interface RequestMeta {
  ip?: string | null;
  userAgent?: string | null;
}

// --------------------------------------------------------------------------
// One-time tokens (invite / reset)
// --------------------------------------------------------------------------

/** Issues a fresh link token and voids any earlier unused one of the same kind, so only the latest email works. */
async function issueToken(userId: string, kind: 'invite' | 'reset', ttlMs: number): Promise<string> {
  const token = `${kind === 'invite' ? 'inv' : 'rst'}_${randomBytes(32).toString('base64url')}`;
  await prisma.$transaction([
    prisma.userToken.updateMany({ where: { userId, kind, usedAt: null }, data: { usedAt: new Date() } }),
    prisma.userToken.create({ data: { userId, kind, tokenHash: sha256(token), expiresAt: new Date(Date.now() + ttlMs) } }),
  ]);
  return token;
}

/** Marks a token used and returns its user, or throws. The conditional update makes a link single-use even under a race. */
async function claimToken(token: string, kind: 'invite' | 'reset', precheck?: (user: User) => void): Promise<User> {
  const row = await prisma.userToken.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  const invalid = new HttpError(400, 'This link is invalid or has expired. Ask for a new one.', 'invalid_token');
  if (!row || row.kind !== kind || row.usedAt || row.expiresAt.getTime() <= Date.now()) throw invalid;
  // Checks that can fail on the person's input (a weak password) run before the link is spent, so a typo does not burn it.
  precheck?.(row.user);
  const claimed = await prisma.userToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  if (claimed.count !== 1) throw invalid;
  return row.user;
}

export interface InviteResult {
  emailSent: boolean;
  /** Present only when the email could not be sent (for example SMTP is not configured), so the inviter can pass it on by hand. */
  inviteUrl?: string;
}

export async function sendInvite(user: User, invitedBy: string): Promise<InviteResult> {
  const ttl = env.INVITE_TTL_HOURS * HOUR;
  const token = await issueToken(user.id, 'invite', ttl);
  const url = `${env.PANEL_URL}/accept-invite?token=${encodeURIComponent(token)}`;
  const workspace = user.tenantId ? (await prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { name: true } }))?.name ?? null : null;
  const emailSent = await trySend(inviteEmail({ to: user.email, name: user.name, workspace, invitedBy, url, hours: env.INVITE_TTL_HOURS }));
  return emailSent ? { emailSent } : { emailSent, inviteUrl: url };
}

// --------------------------------------------------------------------------
// Sign in / out
// --------------------------------------------------------------------------

export async function login(emailInput: string, password: string, meta: RequestMeta) {
  const email = normalizeEmail(emailInput);
  const user = await prisma.user.findUnique({ where: { email } });

  // Always run the hash, even for unknown or not-yet-activated accounts, so response time does not leak which exist.
  const passwordOk = await verifyPassword(password, user?.passwordHash);

  if (user?.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
    throw new HttpError(429, 'Too many failed attempts. Try again later or reset your password.', 'locked');
  }
  if (!user || !passwordOk) {
    if (user) await recordFailure(user);
    throw unauthorized(BAD_LOGIN);
  }
  if (user.status !== 'active') throw unauthorized(BAD_LOGIN);
  if (user.role !== 'super_admin') {
    const tenant = user.tenantId ? await prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { status: true } }) : null;
    if (tenant?.status !== 'active') throw new HttpError(403, 'This workspace is suspended. Contact the platform operator.', 'tenant_suspended');
  }

  await prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() } });
  const session = await createSession(user.id, meta);
  return { ...session, user: toPublicUser(user) };
}

async function recordFailure(user: User) {
  const failures = user.failedLogins + 1;
  const lock = failures >= env.LOGIN_MAX_FAILURES;
  await prisma.user.update({
    where: { id: user.id },
    data: lock ? { failedLogins: 0, lockedUntil: new Date(Date.now() + env.LOGIN_LOCK_MINUTES * MINUTE) } : { failedLogins: failures },
  });
}

// --------------------------------------------------------------------------
// Invitations and password reset
// --------------------------------------------------------------------------

export async function acceptInvite(token: string, password: string, name: string | undefined, meta: RequestMeta) {
  const user = await claimToken(token, 'invite', (u) => {
    if (u.status === 'disabled') throw new HttpError(403, 'This account has been disabled.', 'disabled');
    assertStrongPassword(password, u.email);
  });
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(password), status: 'active', ...(name?.trim() ? { name: name.trim().slice(0, 100) } : {}), lastLoginAt: new Date(), failedLogins: 0, lockedUntil: null },
  });
  const session = await createSession(user.id, meta);
  return { ...session, user: toPublicUser(updated) };
}

/** Always succeeds from the caller's point of view, so the endpoint cannot be used to find out who has an account. */
export async function requestPasswordReset(emailInput: string) {
  const user = await prisma.user.findUnique({ where: { email: normalizeEmail(emailInput) } });
  if (!user || user.status !== 'active') return;
  const token = await issueToken(user.id, 'reset', RESET_TTL_MS);
  await trySend(resetEmail({ to: user.email, url: `${env.PANEL_URL}/reset-password?token=${encodeURIComponent(token)}` }));
}

export async function resetPassword(token: string, password: string) {
  const user = await claimToken(token, 'reset', (u) => {
    if (u.status !== 'active') throw new HttpError(400, 'This link is invalid or has expired. Ask for a new one.', 'invalid_token');
    assertStrongPassword(password, u.email);
  });
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(password), failedLogins: 0, lockedUntil: null } });
  await revokeUserSessions(user.id); // anyone who had the old password is signed out
  return toPublicUser(user);
}

export async function changePassword(userId: string, sessionId: string, current: string, next: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (!(await verifyPassword(current, user.passwordHash))) throw badRequest('Your current password is not correct.');
  assertStrongPassword(next, user.email);
  await prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(next) } });
  await revokeUserSessions(userId, sessionId);
}

export async function getProfile(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { tenant: { select: { id: true, name: true, slug: true, status: true } } } });
  return { user: toPublicUser(user), tenant: user.tenant };
}
