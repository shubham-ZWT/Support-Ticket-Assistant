import type { Request } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { logger } from '../lib/logger';

export interface AuditEntry {
  action: string;
  tenantId?: string | null;
  target?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Records who did what. Never throws: an audit write failing must not fail (or reveal) the action itself,
 * but it is logged loudly. Do not put secrets or customer message text in `metadata`.
 */
export async function audit(req: Request | undefined, entry: AuditEntry, actor?: { userId?: string | null; email?: string | null }) {
  try {
    await prisma.auditLog.create({
      data: {
        actorUserId: actor?.userId ?? req?.auth?.userId ?? null,
        actorEmail: actor?.email ?? req?.auth?.email ?? null,
        tenantId: entry.tenantId ?? null,
        action: entry.action,
        target: entry.target ?? null,
        metadata: (entry.metadata ?? {}) as Prisma.InputJsonValue,
        ip: req?.clientIp ?? req?.ip ?? null,
      },
    });
  } catch (err) {
    logger.error({ err, action: entry.action }, 'audit log write failed');
  }
}

export const AUDIT_PAGE_SIZE = 15;

/** One page of the log, newest first, with the total so the panel can show page numbers. Super admin only (enforced at the route). */
export async function listAudit(opts: { tenantId?: string; page?: number; pageSize?: number } = {}) {
  const pageSize = Math.min(Math.max(opts.pageSize ?? AUDIT_PAGE_SIZE, 1), 100);
  const where = opts.tenantId ? { tenantId: opts.tenantId } : {};
  const total = await prisma.auditLog.count({ where });
  const totalPages = Math.max(Math.ceil(total / pageSize), 1);
  // A page past the end (rows were deleted meanwhile, or a stale link) answers with the last page, not an empty one.
  const page = Math.min(Math.max(opts.page ?? 1, 1), totalPages);
  const items = await prisma.auditLog.findMany({
    where,
    // id breaks ties between rows written in the same millisecond, so no row appears on two pages or on none.
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip: (page - 1) * pageSize,
    take: pageSize,
    include: { tenant: { select: { name: true, slug: true } } },
  });
  return { items, total, page, pageSize, totalPages };
}
