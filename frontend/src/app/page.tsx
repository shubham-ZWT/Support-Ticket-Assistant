'use client';

import { ChevronRight, Plus, Search } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { CreateTenantDialog } from '@/components/CreateTenantDialog';
import { Badge, Button, EmptyState, ErrorNote, Input, PageHeader, Skeleton } from '@/components/ui';
import { timeAgo } from '@/lib/format';
import { useTenants } from '@/queries/tenants';

export default function TenantsPage() {
  const { data, error, isLoading } = useTenants();
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState('');

  const q = query.trim().toLowerCase();
  const shown = (data ?? []).filter((t) => !q || t.name.toLowerCase().includes(q) || t.slug.includes(q));

  return (
    <>
      <PageHeader
        title="Tenants"
        description="One per client, each with its own knowledge base, tone of voice and escalation rules."
        action={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
            New tenant
          </Button>
        }
      />

      {error ? (
        <ErrorNote error={error} />
      ) : isLoading ? (
        <div className="divide-y divide-border border-y border-border">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-4 py-4">
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-44" />
                <Skeleton className="h-3.5 w-28" />
              </div>
            </div>
          ))}
        </div>
      ) : data && data.length > 0 ? (
        <>
          {data.length > 4 ? (
            <div className="relative mb-4 max-w-sm">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter tenants" className="pl-9" aria-label="Filter tenants" />
            </div>
          ) : null}

          <div role="table" aria-label="Tenants">
            <div role="row" className="hidden grid-cols-[1fr_7rem_8rem_1.5rem] gap-4 border-b border-border py-2.5 text-[13.5px] font-medium text-muted sm:grid">
              <span role="columnheader">Name</span>
              <span role="columnheader">Status</span>
              <span role="columnheader">Created</span>
              <span />
            </div>
            {shown.map((t) => (
              <Link
                key={t.id}
                role="row"
                href={`/tenants/${t.id}/knowledge`}
                className="group grid grid-cols-[1fr_auto] items-center gap-4 border-b border-border py-4 transition-colors hover:bg-surface-2/60 sm:grid-cols-[1fr_7rem_8rem_1.5rem]"
              >
                <span role="cell" className="min-w-0">
                  <span className="block truncate text-[15px] font-medium">{t.name}</span>
                  <span className="block truncate font-mono text-[13.5px] text-muted">{t.slug}</span>
                </span>
                <span role="cell" className="hidden sm:block">
                  <Badge tone={t.status === 'active' ? 'ok' : 'warn'}>{t.status}</Badge>
                </span>
                <span role="cell" className="hidden text-[14.5px] text-muted tabular sm:block">
                  {timeAgo(t.createdAt)}
                </span>
                <ChevronRight className="size-4 text-muted transition-transform group-hover:translate-x-0.5" aria-hidden />
              </Link>
            ))}
            {shown.length === 0 ? <p className="py-6 text-[14.5px] text-muted">No tenant matches “{query}”.</p> : null}
          </div>
        </>
      ) : (
        <div className="border-t border-border">
          <EmptyState
            title="No tenants yet"
            description="Create the first tenant, upload its help documents, then try the assistant in the playground."
            action={
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
                New tenant
              </Button>
            }
          />
        </div>
      )}

      <CreateTenantDialog open={creating} onClose={() => setCreating(false)} />
    </>
  );
}
