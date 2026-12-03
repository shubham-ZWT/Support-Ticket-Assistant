import { hashPassword } from '../../src/auth/password';
import { createSession } from '../../src/auth/session.service';
import { prisma } from '../../src/db/prisma';

export const TEST_PASSWORD = 'correct horse battery staple';
let hashed: string | undefined;
// Unique per test process: files run in parallel workers, and a millisecond timestamp alone can collide.
const sequence = `${Date.now().toString(36)}-${process.pid}-${Math.random().toString(36).slice(2, 6)}`;
let n = 0;
const made: string[] = [];

/** An active user plus a live session token, created straight in the database (no email involved). */
export async function makeUser(role: 'super_admin' | 'tenant_admin' | 'agent', tenantId: string | null, opts: { status?: string; email?: string } = {}) {
  hashed ??= await hashPassword(TEST_PASSWORD);
  const email = opts.email ?? `${role}-${sequence}-${n++}@auth.test`;
  const user = await prisma.user.create({
    data: { email, name: `${role} ${n}`, role, tenantId, status: opts.status ?? 'active', passwordHash: hashed },
  });
  made.push(user.id);
  const session = await createSession(user.id);
  return { user, token: session.token, email, headers: { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' } };
}

/** Removes the users this test file created (and, by cascade, their sessions). Safe to run alongside other test files. */
export async function cleanupMadeUsers() {
  await prisma.user.deleteMany({ where: { id: { in: made } } });
}
