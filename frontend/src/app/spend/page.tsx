'use client';

import Link from 'next/link';
import { Wallet } from 'lucide-react';
import { Badge, EmptyState, ErrorNote, Meter, PageHeader, Skeleton, type Tone } from '@/components/ui';
import { fmtPct, fmtTokens, fmtUsd } from '@/lib/format';
import type { BudgetState } from '@/lib/types';
import { useSpendOverview } from '@/queries/usage';

const STATE: Record<BudgetState, { label: string; tone: Tone }> = {
  none: { label: 'No limit', tone: 'neutral' },
  ok: { label: 'On track', tone: 'ok' },
  warning: { label: 'Nearly used', tone: 'warn' },
  exhausted: { label: 'Paused', tone: 'danger' },
};

/** Platform operator only (the shell redirects everyone else, and the API refuses them). */
export default function SpendPage() {
  const { data, error, isLoading } = useSpendOverview();
  const total = data?.reduce((n, t) => n + t.spentUsd, 0) ?? 0;

  return (
    <>
      <PageHeader title="Usage & budgets" description={`Every tenant's AI spend this month (UTC) against its limit, biggest first. Total so far: ${fmtUsd(total)}.`} />
      {error ? (
        <ErrorNote error={error} />
      ) : isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : data && data.length > 0 ? (
        <div className="overflow-x-auto border-t border-border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-[13.5px] text-muted">
                <th className="py-2.5 pr-4 font-medium">Tenant</th>
                <th className="px-4 py-2.5 text-right font-medium">Spent</th>
                <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">Tokens</th>
                <th className="hidden px-4 py-2.5 text-right font-medium md:table-cell">On own key</th>
                <th className="px-4 py-2.5 font-medium">Budget</th>
                <th className="py-2.5 pl-4 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {data.map((t) => (
                <tr key={t.tenantId} className="border-b border-border align-middle">
                  <td className="py-3 pr-4">
                    <Link href={`/tenants/${t.tenantId}/usage`} className="font-medium underline-offset-2 hover:underline">
                      {t.name}
                    </Link>
                    <span className="block font-mono text-[12.5px] text-muted">{t.slug}</span>
                  </td>
                  <td className="px-4 py-3 text-right tabular">
                    {fmtUsd(t.spentUsd)}
                    {t.testSpentUsd > 0 ? <span className="block text-[12.5px] text-muted">{fmtUsd(t.testSpentUsd)} testing</span> : null}
                  </td>
                  <td className="hidden px-4 py-3 text-right tabular sm:table-cell">{fmtTokens(t.inputTokens + t.outputTokens)}</td>
                  <td className="hidden px-4 py-3 text-right tabular md:table-cell">
                    {t.ownInputTokens + t.ownOutputTokens > 0 ? (
                      <>
                        {fmtTokens(t.ownInputTokens + t.ownOutputTokens)}
                        <span className="block text-[12.5px] text-muted">≈ {fmtUsd(t.ownSpentUsd)} billed to them</span>
                      </>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td className="min-w-44 px-4 py-3">
                    {t.budgetUsd == null ? (
                      <span className="text-muted">—</span>
                    ) : (
                      <>
                        <span className="mb-1.5 flex justify-between text-[13px] tabular">
                          <span>{fmtUsd(t.budgetUsd)}</span>
                          <span className="text-muted">{fmtPct(t.pct)}</span>
                        </span>
                        <Meter value={Math.min(1, (t.pct ?? 0) / 100)} tone={t.state === 'exhausted' ? 'danger' : t.state === 'warning' ? 'warn' : 'accent'} threshold={t.alertPct / 100} />
                      </>
                    )}
                  </td>
                  <td className="py-3 pl-4">
                    <Badge tone={STATE[t.state].tone}>{STATE[t.state].label}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="border-t border-border">
          <EmptyState icon={<Wallet className="size-5" />} title="No tenants yet" description="Spend appears here once tenants start chatting." />
        </div>
      )}
    </>
  );
}
