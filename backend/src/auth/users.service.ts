import { Prisma, type User } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { normalizeEmail, sendInvite, toPublicUser, type InviteResult } from './auth.service';
import { ROLES, type AuthContext, type Role } from './permissions';
import { revokeUserSessions } from './session.service';

export const createUserInput = z.object({
  email: z.string().trim().max(254).email(),
  name: z.string().trim().max(100).default(''),
  role: z.enum(ROLES),
  /** Required for tenant_admin / agent when a super admin creates the user; a tenant admin's own tenant is used. */
  tenantId: z.string().uuid().optional(),
});
export type CreateUserInput = z.infer<typeof createUserInput>;

export const updateUserInput = z
  .object({
    name: z.string().trim().max(100),
    role: z.enum(['tenant_admin', 'agent']),
    status: z.enum(['active', 'disabled']),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
export type UpdateUserInput = z.infer<typeof updateUserInput>;

const isSuper = (a: AuthContext) => a.role === 'super_admin';

/**
 * The target of a management action. Callers outside the platform team only ever see users of their own tenant,
 * and never super admins: anything else is a 404, so ids from other tenants reveal nothing.
 */
async function loadManageable(actor: AuthContext, userId: string): Promise<User> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound('User not found');
  if (!isSuper(actor) && (user.tenantId !== actor.tenantId || user.role === 'super_admin')) throw notFound('User not found');
  return user;
}

/** Stops the last remaining admin from being removed, which would strand the tenant (or the whole platform). */
async function assertNotLastAdmin(actor: AuthContext, target: User) {
  const live = { status: { not: 'disabled' }, id: { not: target.id } };
  if (target.role === 'super_admin') {
    if ((await prisma.user.count({ where: { role: 'super_admin', ...live } })) === 0) throw conflict('This is the last super admin.');
    return;
  }
  // A super admin may deliberately leave a tenant without an admin; a tenant admin may not lock their own team out.
  if (target.role === 'tenant_admin' && !isSuper(actor)) {
    if ((await prisma.user.count({ where: { role: 'tenant_admin', tenantId: target.tenantId, ...live } })) === 0) {
      throw conflict('This is the last admin of the workspace. Make someone else an admin first.');
    }
  }
}

export async function createUser(actor: AuthContext, input: CreateUserInput): Promise<{ user: ReturnType<typeof toPublicUser> } & InviteResult> {
  let tenantId: string | null;
  if (isSuper(actor)) {
    if (input.role === 'super_admin') {
      if (input.tenantId) throw badRequest('A super admin does not belong to a tenant.');
      tenantId = null;
    } else {
      if (!input.tenantId) throw badRequest('tenantId is required for this role.');
      if (!(await prisma.tenant.findUnique({ where: { id: input.tenantId }, select: { id: true } }))) throw notFound('Tenant not found');
      tenantId = input.tenantId;
    }
  } else {
    if (input.role === 'super_admin') throw forbidden('Only a super admin can create a super admin.');
    tenantId = actor.tenantId;
    if (!tenantId) throw forbidden();
    if (input.tenantId && input.tenantId !== tenantId) throw notFound('Tenant not found');
  }

  let user: User;
  try {
    user = await prisma.user.create({ data: { email: normalizeEmail(input.email), name: input.name, role: input.role, tenantId, status: 'invited' } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('An account with this email already exists.');
    throw e;
  }
  const invite = await sendInvite(user, actor.name || actor.email);
  return { user: toPublicUser(user), ...invite };
}

export async function listUsers(actor: AuthContext, filter: { tenantId?: string } = {}) {
  const tenantId = isSuper(actor) ? filter.tenantId : (actor.tenantId ?? undefined);
  if (!isSuper(actor) && !tenantId) throw forbidden();
  const rows = await prisma.user.findMany({
    where: { ...(tenantId ? { tenantId } : {}), ...(isSuper(actor) ? {} : { role: { not: 'super_admin' } }) },
    orderBy: [{ role: 'asc' }, { email: 'asc' }],
    take: 500,
  });
  return rows.map(toPublicUser);
}

export async function updateUser(actor: AuthContext, userId: string, patch: UpdateUserInput) {
  const target = await loadManageable(actor, userId);
  const self = target.id === actor.userId;

  if ((patch.role || patch.status) && self) throw badRequest('You cannot change your own role or status.');
  if (patch.role && target.role === 'super_admin') throw badRequest('A super admin cannot be given a tenant role.');

  const data: Prisma.UserUpdateInput = {};
  if (patch.name !== undefined) data.name = patch.name;

  if (patch.role && patch.role !== target.role) {
    if (target.role === 'tenant_admin') await assertNotLastAdmin(actor, target);
    data.role = patch.role;
  }
  if (patch.status === 'disabled' && target.status !== 'disabled') {
    await assertNotLastAdmin(actor, target);
    data.status = 'disabled';
  } else if (patch.status === 'active' && target.status === 'disabled') {
    // Someone who never accepted their invitation goes back to waiting for it.
    data.status = target.passwordHash ? 'active' : 'invited';
  }

  const updated = await prisma.user.update({ where: { id: target.id }, data });
  if (data.status === 'disabled' || data.role) await revokeUserSessions(target.id); // a role change takes effect at once
  return toPublicUser(updated);
}

export async function resendUserInvite(actor: AuthContext, userId: string) {
  const target = await loadManageable(actor, userId);
  if (target.status !== 'invited') throw conflict('This person has already activated their account.');
  return sendInvite(target, actor.name || actor.email);
}

export async function deleteUser(actor: AuthContext, userId: string) {
  const target = await loadManageable(actor, userId);
  if (target.id === actor.userId) throw badRequest('You cannot delete your own account.');
  if (target.status !== 'disabled') await assertNotLastAdmin(actor, target);
  await prisma.user.delete({ where: { id: target.id } }); // sessions and tokens cascade; their messages keep the text
  return { id: target.id, email: target.email, tenantId: target.tenantId, role: target.role };
}
