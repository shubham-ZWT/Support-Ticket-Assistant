import { http } from '@/lib/http';
import type { CrawlItem, CrawlItemState, CrawlRun, DiscoverResult, PagePreview, RunEstimate, SitemapSelection, SitemapUrlPage } from '@/lib/webTypes';

const web = (tenantId: string) => `/admin/tenants/${tenantId}/kb/web`;
/** Reading a big site can take a little while (a request per sub-sitemap). */
const SLOW = { timeout: 120_000 } as const;

export interface RunRequest {
  rootUrl: string;
  selection: SitemapSelection[];
  exclude: string[];
}

export interface SavedSource {
  id: string;
  name: string;
  config: { rootUrl?: string; selection?: SitemapSelection[]; exclude?: string[] } | null;
  lastSyncAt: string | null;
}

export const kbWebService = {
  discover: (tenantId: string, url: string) => http.post<DiscoverResult>(`${web(tenantId)}/discover`, { url }, SLOW).then((r) => r.data),
  sitemapUrls: (tenantId: string, p: { sitemap: string; root: string; offset: number; limit: number; q: string }) =>
    http
      .get<SitemapUrlPage>(`${web(tenantId)}/sitemaps/urls`, { params: { sitemap: p.sitemap, root: p.root, offset: p.offset, limit: p.limit, ...(p.q ? { q: p.q } : {}) }, ...SLOW })
      .then((r) => r.data),
  preview: (tenantId: string, url: string, root: string) => http.post<PagePreview>(`${web(tenantId)}/preview`, { url, root }, SLOW).then((r) => r.data),
  estimate: (tenantId: string, body: RunRequest) =>
    http.post<{ dryRun: true; estimate: RunEstimate }>(`${web(tenantId)}/runs`, { ...body, dryRun: true }, SLOW).then((r) => r.data.estimate),
  start: (tenantId: string, body: RunRequest) =>
    http.post<{ dryRun: false; runId: string; estimate: RunEstimate }>(`${web(tenantId)}/runs`, { ...body, dryRun: false }, SLOW).then((r) => r.data),
  runs: (tenantId: string) => http.get<CrawlRun[]>(`${web(tenantId)}/runs`).then((r) => r.data),
  items: (tenantId: string, runId: string, p: { state?: CrawlItemState; offset: number; limit: number }) =>
    http
      .get<{ total: number; offset: number; items: CrawlItem[] }>(`${web(tenantId)}/runs/${runId}/items`, { params: { ...(p.state ? { state: p.state } : {}), offset: p.offset, limit: p.limit } })
      .then((r) => r.data),
  retry: (tenantId: string, runId: string) => http.post<{ retried: number }>(`${web(tenantId)}/runs/${runId}/retry`).then((r) => r.data),
  cancel: (tenantId: string, runId: string) => http.post<{ cancelled: boolean }>(`${web(tenantId)}/runs/${runId}/cancel`).then((r) => r.data),
  source: (tenantId: string) => http.get<SavedSource[]>(`${web(tenantId)}/source`).then((r) => r.data),
};
