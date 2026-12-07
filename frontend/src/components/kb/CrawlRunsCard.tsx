'use client';

import { AlertTriangle, CheckCircle2, CircleSlash, Clock, Loader2, RotateCcw, XCircle } from 'lucide-react';
import { useState } from 'react';
import { fmtMs, fmtNum, timeAgo } from '@/lib/format';
import { pathOf } from '@/lib/webSelection';
import type { CrawlItemState, CrawlRun, CrawlRunStatus } from '@/lib/webTypes';
import { useCancelRun, useCrawlRuns, useRetryRun, useRunItems } from '@/queries/kbWeb';
import { Badge, Button, EmptyState, ErrorNote, Notice, Section, Skeleton, Tabs, type Tone } from '../ui';

const RUN_STATUS: Record<CrawlRunStatus, { tone: Tone; label: string; icon: React.ReactNode }> = {
  running: { tone: 'accent', label: 'Running', icon: <Loader2 className="size-3 animate-spin" /> },
  completed: { tone: 'ok', label: 'Finished', icon: <CheckCircle2 className="size-3" /> },
  completed_with_errors: { tone: 'warn', label: 'Finished with errors', icon: <AlertTriangle className="size-3" /> },
  cancelled: { tone: 'neutral', label: 'Cancelled', icon: <XCircle className="size-3" /> },
};

const ITEM_STATE: Record<CrawlItemState, { tone: Tone; label: string; icon: React.ReactNode }> = {
  pending: { tone: 'neutral', label: 'Waiting', icon: <Clock className="size-3" /> },
  fetching: { tone: 'accent', label: 'Reading', icon: <Loader2 className="size-3 animate-spin" /> },
  extracted: { tone: 'accent', label: 'Read', icon: <Clock className="size-3" /> },
  embedding: { tone: 'accent', label: 'Indexing', icon: <Loader2 className="size-3 animate-spin" /> },
  done: { tone: 'ok', label: 'Indexed', icon: <CheckCircle2 className="size-3" /> },
  unchanged: { tone: 'neutral', label: 'Unchanged', icon: <CircleSlash className="size-3" /> },
  skipped: { tone: 'neutral', label: 'Skipped', icon: <CircleSlash className="size-3" /> },
  failed: { tone: 'danger', label: 'Failed', icon: <AlertTriangle className="size-3" /> },
};

const duration = (s: number) => (s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

export function CrawlRunsCard({ tenantId }: { tenantId: string }) {
  const { data, error, isLoading } = useCrawlRuns(tenantId);

  return (
    <Section title="Website crawls" description="Progress of websites being added. Updates automatically; you can leave this page while it runs.">
      {error ? (
        <ErrorNote error={error} />
      ) : isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-16" />
        </div>
      ) : data && data.length > 0 ? (
        <ul className="space-y-4">
          {data.slice(0, 5).map((run) => (
            <RunRow key={run.id} tenantId={tenantId} run={run} />
          ))}
        </ul>
      ) : (
        <EmptyState title="No website added yet" description="Add a sitemap above and its pages will be crawled here." />
      )}
    </Section>
  );
}

function RunRow({ tenantId, run }: { tenantId: string; run: CrawlRun }) {
  const cancel = useCancelRun(tenantId);
  const retry = useRetryRun(tenantId);
  const [details, setDetails] = useState(false);
  const s = RUN_STATUS[run.status];
  const c = run.counts;
  const running = run.status === 'running';
  const waiting = c.pending + c.fetching + c.extracted + c.embedding;
  // Nothing has moved after a while: the usual cause is that the worker process is not running.
  const stalled = running && run.elapsedSeconds > 25 && c.pending === run.total;

  return (
    <li className="rounded-md border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{run.site ?? 'Website'}</p>
          <p className="text-xs text-muted">
            Started {timeAgo(run.createdAt)} · {fmtNum(run.total)} pages{running ? '' : ` · took ${duration(run.elapsedSeconds)}`}
          </p>
        </div>
        <Badge tone={s.tone}>
          {s.icon}
          {s.label}
        </Badge>
      </div>

      <div className="mt-3">
        <div className="h-2 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={run.percent} aria-valuemin={0} aria-valuemax={100}>
          <div className={running ? 'h-full bg-accent transition-all' : run.status === 'completed' ? 'h-full bg-ok' : 'h-full bg-warn'} style={{ width: `${run.percent}%` }} />
        </div>
        <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-muted">
          <span className="font-medium text-fg">{run.percent}%</span>
          <span>{fmtNum(c.done)} indexed</span>
          {c.unchanged ? <span>{fmtNum(c.unchanged)} unchanged</span> : null}
          {c.skipped ? <span>{fmtNum(c.skipped)} skipped</span> : null}
          {c.failed ? <span className="text-danger">{fmtNum(c.failed)} failed</span> : null}
          {running && waiting > 0 ? <span>{fmtNum(waiting)} to go</span> : null}
          {running && run.etaMinutes ? <span>about {run.etaMinutes < 90 ? `${run.etaMinutes} min` : `${(run.etaMinutes / 60).toFixed(1)} h`} left</span> : null}
          {!running && run.stats?.chunks ? <span>{fmtNum(run.stats.chunks)} passages</span> : null}
        </p>
      </div>

      {stalled ? (
        <Notice tone="warn" className="mt-3">
          Nothing has started yet. The crawler runs as a separate process: start it with <span className="font-mono">npm run worker</span> in the backend folder.
        </Notice>
      ) : null}
      <ErrorNote error={cancel.error ?? retry.error} className="mt-3" />

      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="ghost" onClick={() => setDetails((d) => !d)}>
          {details ? 'Hide pages' : 'Show pages'}
        </Button>
        {c.failed > 0 && run.status !== 'cancelled' ? (
          <Button size="sm" variant="secondary" loading={retry.isPending} icon={<RotateCcw className="size-3.5" />} onClick={() => retry.mutate(run.id)}>
            Retry {fmtNum(c.failed)} failed
          </Button>
        ) : null}
        {running ? (
          <Button size="sm" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate(run.id)}>
            Cancel
          </Button>
        ) : null}
      </div>

      {details ? <RunItems tenantId={tenantId} run={run} /> : null}
    </li>
  );
}

type Filter = 'all' | 'failed' | 'skipped' | 'done';

function RunItems({ tenantId, run }: { tenantId: string; run: CrawlRun }) {
  const [filter, setFilter] = useState<Filter>(run.counts.failed > 0 ? 'failed' : 'all');
  const [offset, setOffset] = useState(0);
  const { data, error, isFetching } = useRunItems(tenantId, run.id, filter, offset, run.status === 'running');

  return (
    <div className="mt-4">
      <Tabs
        label="Pages by result"
        value={filter}
        onChange={(v) => {
          setFilter(v);
          setOffset(0);
        }}
        options={[
          { value: 'all', label: `All (${fmtNum(run.total)})` },
          { value: 'done', label: `Indexed (${fmtNum(run.counts.done)})` },
          { value: 'skipped', label: `Skipped (${fmtNum(run.counts.skipped)})` },
          { value: 'failed', label: `Failed (${fmtNum(run.counts.failed)})` },
        ]}
      />
      <ErrorNote error={error} className="mt-3" />
      {data ? (
        <>
          <ul className={`mt-2 divide-y divide-border ${isFetching ? 'opacity-70' : ''}`}>
            {data.items.map((i) => {
              const st = ITEM_STATE[i.state];
              return (
                <li key={i.id} className="py-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate font-mono text-[12.5px]" title={i.url}>
                      {pathOf(i.url)}
                    </span>
                    <Badge tone={st.tone}>
                      {st.icon}
                      {st.label}
                    </Badge>
                  </div>
                  <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted">
                    {i.title ? <span className="max-w-96 truncate">{i.title}</span> : null}
                    {i.wordCount ? <span>{fmtNum(i.wordCount)} words</span> : null}
                    {i.chunks ? <span>{i.chunks} passages</span> : null}
                    {i.stats?.fetchMs ? <span>read in {fmtMs(i.stats.fetchMs)}</span> : null}
                    {i.stats?.embedMs ? <span>indexed in {fmtMs(i.stats.embedMs)}</span> : null}
                  </p>
                  {i.error ? <p className={`mt-0.5 text-xs ${i.state === 'failed' ? 'text-danger' : 'text-muted'}`}>{i.error}</p> : null}
                </li>
              );
            })}
            {data.items.length === 0 ? <li className="py-4 text-sm text-muted">Nothing here.</li> : null}
          </ul>
          {data.total > 50 ? (
            <div className="mt-2 flex items-center justify-between text-xs text-muted">
              <span>
                {fmtNum(data.offset + 1)}–{fmtNum(Math.min(data.offset + 50, data.total))} of {fmtNum(data.total)}
              </span>
              <span className="flex gap-1">
                <Button size="sm" variant="ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>
                  Previous
                </Button>
                <Button size="sm" variant="ghost" disabled={offset + 50 >= data.total} onClick={() => setOffset(offset + 50)}>
                  Next
                </Button>
              </span>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
