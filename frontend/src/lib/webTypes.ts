// ---- Website (sitemap) knowledge sources ------------------------------------

export interface DiscoveredSitemap {
  url: string;
  kind: string;
  lastmod: string | null;
  /** Null when the sitemap could not be read. */
  urlCount: number | null;
  error?: string;
}

export interface DiscoverResult {
  rootUrl: string;
  host: string;
  sitemaps: DiscoveredSitemap[];
}

export interface SitemapUrlPage {
  total: number;
  offset: number;
  urls: { loc: string; lastmod: string | null }[];
}

export type SelectionMode = 'all' | 'only' | 'except';

/** What was ticked for one sub-sitemap. `all`: every page. `only`: just `urls`. `except`: every page but `urls`. */
export interface SitemapSelection {
  sitemap: string;
  mode: SelectionMode;
  urls?: string[];
}

export interface RunEstimate {
  pages: number;
  byKind: Record<string, number>;
  estChunks: number;
  chunksPerSec: number;
  rateSource: 'measured' | 'default';
  estMinutes: number;
}

export type CrawlItemState = 'pending' | 'fetching' | 'extracted' | 'embedding' | 'done' | 'unchanged' | 'skipped' | 'failed';
export type CrawlRunStatus = 'running' | 'completed' | 'completed_with_errors' | 'cancelled';

export interface CrawlRun {
  id: string;
  status: CrawlRunStatus;
  total: number;
  finished: number;
  percent: number;
  counts: Record<CrawlItemState, number>;
  createdAt: string;
  finishedAt: string | null;
  elapsedSeconds: number;
  etaMinutes: number | null;
  estimate: RunEstimate | null;
  stats: { done?: number; unchanged?: number; skipped?: number; failed?: number; chunks?: number; durationMs?: number; embedChunksPerSec?: number | null } | null;
  site?: string;
}

export interface CrawlItem {
  id: string;
  url: string;
  kind: string | null;
  state: CrawlItemState;
  attempts: number;
  error: string | null;
  httpStatus: number | null;
  title: string | null;
  wordCount: number | null;
  chunks: number | null;
  stats: { fetchMs?: number; extractMs?: number; embedMs?: number; method?: string } | null;
  updatedAt: string;
}

export interface PagePreview {
  url: string;
  finalUrl: string;
  status: number;
  title: string;
  description: string | null;
  words: number;
  method: string;
  noindex: boolean;
  chunkCount: number;
  tokens: number;
  fetchMs: number;
  extractMs: number;
  willBeSkipped: string | null;
  markdown: string;
  chunks: { ordinal: number; headingPath: string; tokens: number; text: string }[];
}
