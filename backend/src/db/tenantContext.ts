import { Prisma } from '@prisma/client';
import { prisma } from './prisma';

export type Tx = Prisma.TransactionClient;

/**
 * Runs `fn` inside a transaction scoped to one tenant.
 *
 * `set_config('app.tenant_id', ..., true)` is transaction-local, so the value cannot
 * leak to another request on the same pooled connection. Row-Level Security policies
 * read it, which means every query made through `tx` can only see this tenant's rows.
 *
 * ALL access to tenant-owned tables must go through this helper.
 */
export async function withTenant<T>(
  tenantId: string,
  fn: (tx: Tx) => Promise<T>,
  options?: { timeoutMs?: number },
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return fn(tx);
    },
    { timeout: options?.timeoutMs ?? 15_000 },
  );
}
