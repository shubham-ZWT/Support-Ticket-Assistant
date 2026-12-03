'use client';

import { AlertTriangle, CheckCircle2, CircleSlash, Clock, Loader2 } from 'lucide-react';
import { useJobs } from '@/queries/kb';
import { fmtMs, fmtNum, timeAgo } from '@/lib/format';
import type { JobStatus } from '@/lib/types';
import { Badge, EmptyState, ErrorNote, Section, Skeleton, type Tone } from '../ui';

const STATUS: Record<JobStatus, { tone: Tone; label: string; icon: React.ReactNode }> = {
  queued: { tone: 'neutral', label: 'Queued', icon: <Clock className="size-3" /> },
  processing: { tone: 'accent', label: 'Processing', icon: <Loader2 className="size-3 animate-spin" /> },
  ready: { tone: 'ok', label: 'Ready', icon: <CheckCircle2 className="size-3" /> },
  unchanged: { tone: 'neutral', label: 'Unchanged', icon: <CircleSlash className="size-3" /> },
  failed: { tone: 'danger', label: 'Failed', icon: <AlertTriangle className="size-3" /> },
};

export function JobsCard({ tenantId, className }: { tenantId: string; className?: string }) {
  const { data, error, isLoading } = useJobs(tenantId);

  return (
    <Section title="Ingestion activity" description="Updates automatically while files are processing." className={className}>
      {error ? (
        <ErrorNote error={error} />
      ) : isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : data && data.length > 0 ? (
        <ul className="divide-y divide-border border-t border-border">
          {data.slice(0, 8).map((j) => {
            const s = STATUS[j.status];
            const warnings = j.stats?.warnings?.length ?? 0;
            return (
              <li key={j.id} className="py-3.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-sm font-medium">{j.filename}</span>
                  <Badge tone={s.tone}>
                    {s.icon}
                    {s.label}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-muted">
                  {j.status === 'ready' && j.stats
                    ? `${fmtNum(j.stats.chunks)} chunks · ${fmtNum(j.stats.tokens)} tokens · ${fmtMs(j.stats.ms)}${j.stats.replacedExisting ? ' · replaced previous version' : ''}`
                    : j.status === 'unchanged'
                      ? 'Identical content was already ingested'
                      : j.status === 'failed'
                        ? null
                        : `Started ${timeAgo(j.createdAt)}`}
                </p>
                {j.error ? <p className="mt-1 text-xs text-danger">{j.error}</p> : null}
                {warnings > 0 ? (
                  <p className="mt-1 text-xs text-warn" title={j.stats?.warnings?.join('\n')}>
                    {warnings} {warnings === 1 ? 'warning' : 'warnings'}: {j.stats?.warnings?.[0]}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState title="Nothing ingested yet" description="Uploaded files appear here with their processing status." />
      )}
    </Section>
  );
}
