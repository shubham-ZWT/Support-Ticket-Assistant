import { randomBytes } from 'node:crypto';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { sha256 } from '../lib/crypto';
import { unauthorized } from '../lib/errors';
import { isRole, type AuthContext } from './permissions';

const HOUR = 3_600_000;
/** `last_seen_at` is only rewritten when it is this stale, so a busy page does not write on every request. */
const TOUCH_EVERY_MS = 60_000;

export async function createSession(userId: string, meta: { ip?: string | null; userAgent?: string | null } = {}) {
  const token = `sta_${randomBytes(32).toString('base64url')}`;
  const expiresAt = new Date(Date.now() + env.SESSION_MAX_DAYS * 24 * HOUR);
  await prisma.session.create({
    data: { userId, tokenHash: sha256(token), expiresAt, ip: meta.ip ?? null, userAgent: meta.userAgent?.slice(0, 300) ?? null },
  });
  return { token, expiresAt };
}

/**
 * Resolves a bearer token to the caller, or throws 401. Rejects revoked, expired and idle sessions, disabled users,
 * and members of a suspended tenant, so those take effect on the very next request.
 */
export async function resolveSession(token: string): Promise<AuthContext> {
  const session = await prisma.session.findUnique({
    where: { tokenHash: sha256(token) },
    include: { user: { include: { tenant: { select: { status: true } } } } },
  });
  const now = Date.now();
  if (!session || session.revokedAt || session.expiresAt.getTime() <= now) throw unauthorized('Please sign in again.');
  if (now - session.lastSeenAt.getTime() > env.SESSION_IDLE_HOURS * HOUR) throw unauthorized('Your session timed out. Please sign in again.');

  const user = session.user;
  if (user.status !== 'active' || !isRole(user.role)) throw unauthorized('This account is not active.');
  if (user.role !== 'super_admin' && user.tenant?.status !== 'active') throw unauthorized('This workspace is suspended.');

  if (now - session.lastSeenAt.getTime() > TOUCH_EVERY_MS) {
    await prisma.session.update({ where: { id: session.id }, data: { lastSeenAt: new Date(now) } }).catch(() => undefined);
  }
  return { userId: user.id, email: user.email, name: user.name, role: user.role, tenantId: user.tenantId, sessionId: session.id };
}

export async function revokeSession(sessionId: string) {
  await prisma.session.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date() } });
}

/** Signs a user out everywhere, optionally keeping the session making the request. */
export async function revokeUserSessions(userId: string, exceptSessionId?: string) {
  await prisma.session.updateMany({
    where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
    data: { revokedAt: new Date() },
  });
}

/** Housekeeping: deletes sessions and used or expired one-time tokens that can never be valid again. */
export async function purgeExpiredAuthRows() {
  const cutoff = new Date(Date.now() - 24 * HOUR);
  await prisma.session.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] } });
  await prisma.userToken.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { usedAt: { lt: cutoff } }] } });
}
