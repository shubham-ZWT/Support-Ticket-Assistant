'use client';

import { ScrollText } from 'lucide-react';
import { useState } from 'react';
import { Pagination } from '@/components/Pagination';
import { EmptyState, ErrorNote, PageHeader, Skeleton } from '@/components/ui';
import { timeAgo } from '@/lib/format';
import { useAuditLog } from '@/queries/users';

export default function AuditPage() {
  const [page, setPage] = useState(1);
  const { data, error, isLoading, isPlaceholderData } = useAuditLog(page);
  const rows = data?.items ?? [];

  return (
    <>
      <PageHeader title="Audit log" description="Who did what, newest first: sign-ins, tenant changes, invitations, configuration and API key changes." />
      {error ? (
        <ErrorNote error={error} />
      ) : isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : data && rows.length > 0 ? (
        <>
          <div className={isPlaceholderData ? 'overflow-x-auto border-t border-border opacity-60 transition-opacity' : 'overflow-x-auto border-t border-border transition-opacity'}>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-[13.5px] text-muted">
                  <th className="py-2.5 pr-4 font-medium">When</th>
                  <th className="px-4 py-2.5 font-medium">Who</th>
                  <th className="px-4 py-2.5 font-medium">Action</th>
                  <th className="px-4 py-2.5 font-medium">Target</th>
                  <th className="hidden px-4 py-2.5 font-medium md:table-cell">Workspace</th>
                  <th className="hidden px-4 py-2.5 font-medium lg:table-cell">IP</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-b border-border">
                    <td className="py-2.5 pr-4 whitespace-nowrap text-muted tabular" title={new Date(r.createdAt).toLocaleString()}>
                      {timeAgo(r.createdAt)}
                    </td>
                    <td className="px-4 py-2.5">{r.actorEmail ?? <span className="text-muted">anonymous</span>}</td>
                    <td className="px-4 py-2.5 font-mono text-[13px]">{r.action}</td>
                    <td className="max-w-56 truncate px-4 py-2.5 text-fg-2">{r.target ?? ''}</td>
                    <td className="hidden px-4 py-2.5 text-fg-2 md:table-cell">{r.tenant?.name ?? ''}</td>
                    <td className="hidden px-4 py-2.5 font-mono text-[13px] text-muted lg:table-cell">{r.ip ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={data.page} pageSize={data.pageSize} total={data.total} totalPages={data.totalPages} loading={isPlaceholderData} onPage={setPage} />
        </>
      ) : (
        <div className="border-t border-border">
          <EmptyState icon={<ScrollText className="size-5" />} title="Nothing recorded yet" description="Actions appear here as people use the panel." />
        </div>
      )}
    </>
  );
}
