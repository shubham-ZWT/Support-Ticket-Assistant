'use client';

import { ChevronDown, ChevronRight, Eye, Globe, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtNum, timeAgo } from '@/lib/format';
import { allSel, DEFAULT_ON, fromSelection, isUrlSelected, kindLabel, pathOf, selectedCount, selState, toggleSitemap, toggleUrl, toSelection, type Sel } from '@/lib/webSelection';
import type { DiscoverResult, DiscoveredSitemap, PagePreview, RunEstimate } from '@/lib/webTypes';
import { useDiscover, useEstimateRun, usePreviewPage, useSavedSource, useSitemapUrls, useStartRun } from '@/queries/kbWeb';
import { Badge, Button, ErrorNote, Input, Modal, Notice, Section, Spinner, Textarea } from '../ui';
import { ChunkList } from './PreviewModal';

const PAGE = 100;

function TriCheckbox({ state, onChange, label }: { state: 'none' | 'partial' | 'all'; onChange: () => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'partial';
  }, [state]);
  return <input ref={ref} type="checkbox" aria-label={label} checked={state === 'all'} onChange={onChange} className="size-4 shrink-0 cursor-pointer accent-[var(--ink)]" />;
}

export function WebsiteCard({ tenantId }: { tenantId: string }) {
  const discover = useDiscover(tenantId);
  const estimate = useEstimateRun(tenantId);
  const start = useStartRun(tenantId);
  const preview = usePreviewPage(tenantId);
  const saved = useSavedSource(tenantId);

  const [address, setAddress] = useState('');
  const [found, setFound] = useState<DiscoverResult | null>(null);
  const [sel, setSel] = useState<Record<string, Sel>>({});
  const [exclude, setExclude] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<PagePreview | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<unknown>(null);
  const [started, setStarted] = useState(false);

  // Prefill with the site chosen last time.
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current || !saved.data) return;
    prefilled.current = true;
    const root = saved.data[0]?.config?.rootUrl;
    if (root) setAddress(root);
  }, [saved.data]);

  const excludeList = useMemo(() => exclude.split('\n').map((l) => l.trim()).filter(Boolean), [exclude]);
  const request = useMemo(() => (found ? { rootUrl: found.rootUrl, selection: toSelection(sel), exclude: excludeList } : null), [found, sel, excludeList]);
  const requestKey = request ? JSON.stringify(request) : '';

  // Work out pages / chunks / minutes shortly after the ticks stop changing.
  const { mutate: runEstimate, reset: resetEstimate } = estimate;
  useEffect(() => {
    if (!request || request.selection.length === 0) {
      resetEstimate();
      return;
    }
    const t = setTimeout(() => runEstimate(request), 700);
    return () => clearTimeout(t);
    // requestKey stands for `request`: it only changes when the content does.
  }, [requestKey]); // eslint-disable-line react-hooks/exhaustive-deps

  async function find() {
    setStarted(false);
    setFound(null);
    estimate.reset();
    const result = await discover.mutateAsync(address.trim());
    setFound(result);
    setAddress(result.rootUrl);
    setOpen(null);

    // Last time's choice for this same site, otherwise the sub-sitemaps that carry real content.
    const savedFor = saved.data?.find((s) => s.config?.rootUrl === result.rootUrl)?.config?.selection;
    if (savedFor?.length) {
      setSel(fromSelection(savedFor));
    } else {
      const next: Record<string, Sel> = {};
      for (const s of result.sitemaps) if ((s.urlCount ?? 0) > 0 && DEFAULT_ON.has(s.kind)) next[s.url] = allSel();
      setSel(next);
    }
  }

  async function openPreview(url: string) {
    if (!found) return;
    setPreviewUrl(url);
    setPreviewError(null);
    setPreviewing(null);
    try {
      setPreviewing(await preview.mutateAsync({ url, root: found.rootUrl }));
    } catch (e) {
      setPreviewError(e);
    }
  }

  async function begin() {
    if (!request) return;
    await start.mutateAsync(request);
    setStarted(true);
  }

  const totalSelected = found ? found.sitemaps.reduce((n, s) => n + selectedCount(sel[s.url], s.urlCount ?? 0), 0) : 0;
  const totalPages = found ? found.sitemaps.reduce((n, s) => n + (s.urlCount ?? 0), 0) : 0;

  return (
    <Section
      title="Add a website"
      description="Enter a sitemap address. We list what is on the site; you choose which sections and pages become part of the knowledge base."
    >
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (address.trim()) void find().catch(() => undefined);
        }}
      >
        <Input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="https://www.example.com/sitemap.xml" inputMode="url" aria-label="Sitemap address" className="flex-1" />
        <Button type="submit" variant="primary" loading={discover.isPending} disabled={!address.trim()} icon={<Globe className="size-4" />}>
          Find pages
        </Button>
      </form>
      <ErrorNote error={discover.error} className="mt-3" />

      {found ? (
        <div className="mt-6 space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-sm">
              <span className="font-medium">{found.host}</span> <span className="text-muted">· {found.sitemaps.length} sections · {fmtNum(totalPages)} pages</span>
            </p>
            <div className="flex gap-2 text-[13.5px]">
              <button type="button" className="text-accent hover:underline" onClick={() => setSel(Object.fromEntries(found.sitemaps.filter((s) => (s.urlCount ?? 0) > 0).map((s) => [s.url, allSel()])))}>
                Select all
              </button>
              <span className="text-muted">·</span>
              <button type="button" className="text-accent hover:underline" onClick={() => setSel({})}>
                Clear
              </button>
            </div>
          </div>

          <ul className="divide-y divide-border rounded-md border border-border">
            {found.sitemaps.map((s) => (
              <SitemapRow
                key={s.url}
                tenantId={tenantId}
                root={found.rootUrl}
                sitemap={s}
                sel={sel[s.url]}
                expanded={open === s.url}
                onExpand={() => setOpen(open === s.url ? null : s.url)}
                onToggleSitemap={() => setSel((cur) => ({ ...cur, [s.url]: toggleSitemap(cur[s.url]) }))}
                onToggleUrl={(url) => setSel((cur) => ({ ...cur, [s.url]: toggleUrl(cur[s.url], url) }))}
                onPreview={openPreview}
              />
            ))}
          </ul>

          <details className="text-sm">
            <summary className="cursor-pointer text-muted hover:text-fg">Skip pages by address (optional)</summary>
            <div className="mt-2">
              <Textarea value={exclude} onChange={(e) => setExclude(e.target.value)} placeholder={'/tag/*\n/author/*\n/privacy-policy/'} className="min-h-20 font-mono text-[13px]" aria-label="Addresses to skip" />
              <p className="mt-1 text-xs text-muted">One per line. * matches anything, so /tag/* skips every page under /tag/.</p>
            </div>
          </details>

          <Summary estimate={estimate.data ?? null} pending={estimate.isPending} error={estimate.error} selected={totalSelected} />

          {started ? (
            <Notice tone="ok">
              Crawl started. Progress is shown below under “Website crawls”. Pages are fetched politely and added to the knowledge base as they are processed.
            </Notice>
          ) : null}
          <ErrorNote error={start.error} />

          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" loading={start.isPending} disabled={totalSelected === 0 || estimate.isPending || Boolean(estimate.error)} onClick={() => void begin().catch(() => undefined)}>
              {totalSelected > 0 ? `Build knowledge base from ${fmtNum(totalSelected)} pages` : 'Choose at least one section'}
            </Button>
            <p className="text-xs text-muted">The crawler runs in the background; you can leave this page.</p>
          </div>
        </div>
      ) : null}

      <PreviewDialog
        open={previewUrl !== null}
        url={previewUrl}
        data={previewing}
        error={previewError}
        onClose={() => {
          setPreviewUrl(null);
          setPreviewing(null);
          setPreviewError(null);
        }}
      />
    </Section>
  );
}

function Summary({ estimate, pending, error, selected }: { estimate: RunEstimate | null; pending: boolean; error: unknown; selected: number }) {
  if (selected === 0) return null;
  if (error) return <ErrorNote error={error} />;
  if (pending && !estimate) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted">
        <Spinner /> Working out how long this will take…
      </p>
    );
  }
  if (!estimate) return null;
  return (
    <div className="rounded-md bg-surface-2 px-4 py-3 text-sm">
      <p>
        <span className="font-medium">{fmtNum(estimate.pages)} pages</span> · about {fmtNum(estimate.estChunks)} searchable passages · roughly{' '}
        <span className="font-medium">{estimate.estMinutes < 90 ? `${estimate.estMinutes} min` : `${(estimate.estMinutes / 60).toFixed(1)} hours`}</span>
      </p>
      <p className="mt-1 text-xs text-muted">
        Based on {estimate.rateSource === 'measured' ? 'your measured indexing speed' : 'a default speed (no measurement yet)'} of {estimate.chunksPerSec} passages per second. Pages with very little text are skipped.
      </p>
    </div>
  );
}

function SitemapRow({
  tenantId,
  root,
  sitemap,
  sel,
  expanded,
  onExpand,
  onToggleSitemap,
  onToggleUrl,
  onPreview,
}: {
  tenantId: string;
  root: string;
  sitemap: DiscoveredSitemap;
  sel: Sel | undefined;
  expanded: boolean;
  onExpand: () => void;
  onToggleSitemap: () => void;
  onToggleUrl: (url: string) => void;
  onPreview: (url: string) => void;
}) {
  const total = sitemap.urlCount ?? 0;
  const chosen = selectedCount(sel, total);
  const disabled = sitemap.urlCount === null || total === 0;
  const file = pathOf(sitemap.url).replace(/^\//, '');

  return (
    <li>
      <div className="flex items-center gap-3 px-3 py-3">
        <TriCheckbox state={selState(sel)} onChange={onToggleSitemap} label={`Select all pages in ${kindLabel(sitemap.kind)}`} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">
            {kindLabel(sitemap.kind)} <span className="font-normal text-muted">· {file}</span>
          </p>
          {sitemap.error ? (
            <p className="text-xs text-danger">Could not be read: {sitemap.error}</p>
          ) : (
            <p className="text-xs text-muted">
              {sitemap.lastmod ? `Updated ${timeAgo(sitemap.lastmod)}` : 'No update date'}
              {total === 0 ? ' · empty' : ''}
            </p>
          )}
        </div>
        <span className="shrink-0 text-sm tabular-nums text-muted">{chosen > 0 ? `${fmtNum(chosen)} of ${fmtNum(total)}` : fmtNum(total)} pages</span>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={onExpand} icon={expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />} aria-expanded={expanded}>
          Choose pages
        </Button>
      </div>
      {expanded ? <UrlList tenantId={tenantId} root={root} sitemap={sitemap} sel={sel} onToggleUrl={onToggleUrl} onPreview={onPreview} /> : null}
    </li>
  );
}

function UrlList({ tenantId, root, sitemap, sel, onToggleUrl, onPreview }: { tenantId: string; root: string; sitemap: DiscoveredSitemap; sel: Sel | undefined; onToggleUrl: (url: string) => void; onPreview: (url: string) => void }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(q.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const { data, error, isFetching } = useSitemapUrls(tenantId, { sitemap: sitemap.url, root, q: debounced, offset, limit: PAGE, enabled: true });

  return (
    <div className="border-t border-border bg-surface-2/40 px-3 py-3">
      <div className="mb-2 flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter pages by address" className="h-9 pl-8 text-[13.5px]" aria-label="Filter pages" />
        </div>
        {isFetching ? <Spinner /> : null}
      </div>
      <ErrorNote error={error} />
      {data ? (
        <>
          <ul className="max-h-80 divide-y divide-border overflow-y-auto rounded-md border border-border bg-surface">
            {data.urls.map((u) => (
              <li key={u.loc} className="flex items-center gap-3 px-3 py-2">
                <input type="checkbox" aria-label={`Include ${pathOf(u.loc)}`} checked={isUrlSelected(sel, u.loc)} onChange={() => onToggleUrl(u.loc)} className="size-4 shrink-0 cursor-pointer accent-[var(--ink)]" />
                <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]" title={u.loc}>
                  {pathOf(u.loc)}
                </span>
                {u.lastmod ? <span className="hidden shrink-0 text-xs text-muted sm:inline">{timeAgo(u.lastmod)}</span> : null}
                <Button size="sm" variant="ghost" icon={<Eye className="size-3.5" />} onClick={() => onPreview(u.loc)} aria-label={`Preview ${pathOf(u.loc)}`}>
                  Preview
                </Button>
              </li>
            ))}
            {data.urls.length === 0 ? <li className="px-3 py-4 text-sm text-muted">No pages match.</li> : null}
          </ul>
          <div className="mt-2 flex items-center justify-between text-xs text-muted">
            <span>
              {fmtNum(Math.min(data.offset + 1, data.total))}–{fmtNum(Math.min(data.offset + PAGE, data.total))} of {fmtNum(data.total)}
            </span>
            <span className="flex gap-1">
              <Button size="sm" variant="ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
                Previous
              </Button>
              <Button size="sm" variant="ghost" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>
                Next
              </Button>
            </span>
          </div>
        </>
      ) : !error ? (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      ) : null}
    </div>
  );
}

function PreviewDialog({ open, url, data, error, onClose }: { open: boolean; url: string | null; data: PagePreview | null; error: unknown; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} size="xl" title={data ? `Preview: ${data.title}` : 'Preview'} description={url ?? undefined} footer={<Button onClick={onClose}>Close</Button>}>
      {error ? (
        <ErrorNote error={error} />
      ) : !data ? (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted">
          <Spinner /> Fetching the page…
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Badge tone={data.status < 400 ? 'ok' : 'danger'}>HTTP {data.status}</Badge>
            <Badge tone="accent">{fmtNum(data.words)} words</Badge>
            <Badge>{data.chunkCount} passages</Badge>
            <Badge>{fmtNum(data.tokens)} tokens</Badge>
            <Badge>read via {data.method}</Badge>
            <Badge>fetch {data.fetchMs} ms</Badge>
          </div>
          {data.willBeSkipped ? <Notice tone="warn">This page would be skipped: {data.willBeSkipped}.</Notice> : null}
          {data.description ? <p className="text-sm text-muted">{data.description}</p> : null}
          <div>
            <p className="mb-1.5 text-xs font-medium text-muted">What the assistant will read</p>
            <pre className="max-h-64 overflow-auto rounded-md border border-border bg-surface-2/50 px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap">{data.markdown}</pre>
          </div>
          <div>
            <p className="mb-1.5 text-xs font-medium text-muted">How it is split{data.chunkCount > data.chunks.length ? ` (first ${data.chunks.length} of ${data.chunkCount})` : ''}</p>
            <ChunkList chunks={data.chunks.map((c) => ({ ordinal: c.ordinal, headingPath: c.headingPath, tokens: c.tokens, metadata: {}, text: c.text }))} />
          </div>
        </div>
      )}
    </Modal>
  );
}
