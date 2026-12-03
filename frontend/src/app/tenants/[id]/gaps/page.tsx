'use client';

import { Check, EyeOff, RotateCcw, Search } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { Badge, Button, EmptyState, ErrorNote, Skeleton, Tabs } from '@/components/ui';
import { useGaps, useSetGapStatus } from '@/queries/conversations';
import { timeAgo } from '@/lib/format';
import type { Gap } from '@/lib/types';

const TABS: { value: Gap['status']; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'ignored', label: 'Ignored' },
];

export default function GapsPage() {
  const { id } = useParams<{ id: string }>();
  const [status, setStatus] = useState<Gap['status']>('open');
  const { data, error, isLoading } = useGaps(id, status);
  const update = useSetGapStatus(id);
  const actionError = update.error;

  function setGap(gap: Gap, next: Gap['status']) {
    update.mutate({ gapId: gap.id, status: next });
  }

  return (
    <div>
      <p className="mb-5 max-w-2xl text-[14.5px] leading-snug text-muted">Write or update an article for a question, then mark the gap resolved. Personal data in questions is masked.</p>
      <Tabs label="Gap status" value={status} onChange={setStatus} options={TABS} />
      <ErrorNote error={actionError} className="mt-4" />
      {error ? (
        <div className="mt-4">
          <ErrorNote error={error} />
        </div>
      ) : isLoading ? (
        <div className="mt-4 space-y-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : data && data.length > 0 ? (
        <ul className="divide-y divide-border border-b border-border">
          {data.map((g) => (
            <li key={g.id} className="flex items-center gap-4 py-4">
              <Badge tone="accent" className="w-14 shrink-0 justify-center tabular">
                {g.count}×
              </Badge>
              <div className="min-w-0 flex-1">
                <p className="text-[15px]">{g.query}</p>
                <p className="text-[14px] text-muted">Last asked {timeAgo(g.lastSeen)}</p>
              </div>
              {status === 'open' ? (
                <>
                  <Button size="sm" icon={<Check className="size-4" />} onClick={() => setGap(g, 'resolved')}>
                    Resolved
                  </Button>
                  <Button size="sm" variant="ghost" icon={<EyeOff className="size-4" />} onClick={() => setGap(g, 'ignored')}>
                    Ignore
                  </Button>
                </>
              ) : (
                <Button size="sm" variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => setGap(g, 'open')}>
                  Reopen
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState icon={<Search className="size-5" />} title={status === 'open' ? 'No open gaps' : `Nothing ${status}`} description={status === 'open' ? 'When a question cannot be answered from the documents it is listed here.' : undefined} />
      )}
    </div>
  );
}
