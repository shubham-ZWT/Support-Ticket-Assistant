import { withTenant } from '../db/tenantContext';
import { notFound } from '../lib/errors';

/** KB gaps: questions the knowledge base could not answer, most frequent first. Feeds the weekly review. */
export async function listGaps(tenantId: string, status: 'open' | 'resolved' | 'ignored' = 'open') {
  return withTenant(tenantId, (tx) =>
    tx.kbGap.findMany({ where: { status }, orderBy: [{ count: 'desc' }, { lastSeen: 'desc' }], take: 200 }),
  );
}

export async function setGapStatus(tenantId: string, gapId: string, status: 'open' | 'resolved' | 'ignored') {
  const res = await withTenant(tenantId, (tx) => tx.kbGap.updateMany({ where: { id: gapId }, data: { status } }));
  if (res.count === 0) throw notFound('Gap not found');
}
