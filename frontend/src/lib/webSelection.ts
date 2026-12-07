import type { SitemapSelection } from './webTypes';

/**
 * What is ticked inside ONE sub-sitemap, without needing its full URL list (a blog can have thousands):
 * - `all`: every page is ticked, except those in `excluded`;
 * - otherwise: only the pages in `included` are ticked.
 */
export interface Sel {
  all: boolean;
  included: Set<string>;
  excluded: Set<string>;
}

export type SelState = 'none' | 'partial' | 'all';

export const emptySel = (): Sel => ({ all: false, included: new Set(), excluded: new Set() });
export const allSel = (): Sel => ({ all: true, included: new Set(), excluded: new Set() });

export function selState(s: Sel | undefined): SelState {
  if (!s) return 'none';
  if (s.all) return s.excluded.size === 0 ? 'all' : 'partial';
  return s.included.size === 0 ? 'none' : 'partial';
}

export const selectedCount = (s: Sel | undefined, total: number) => (!s ? 0 : s.all ? Math.max(0, total - s.excluded.size) : s.included.size);

export const isUrlSelected = (s: Sel | undefined, url: string) => (!s ? false : s.all ? !s.excluded.has(url) : s.included.has(url));

const flip = (set: Set<string>, url: string) => {
  const next = new Set(set);
  if (next.has(url)) next.delete(url);
  else next.add(url);
  return next;
};

/** Tick or untick one page. */
export function toggleUrl(s: Sel | undefined, url: string): Sel {
  const cur = s ?? emptySel();
  return cur.all ? { ...cur, excluded: flip(cur.excluded, url) } : { ...cur, included: flip(cur.included, url) };
}

/** The sitemap's own checkbox: anything but fully ticked becomes fully ticked; fully ticked becomes empty. */
export const toggleSitemap = (s: Sel | undefined): Sel => (selState(s) === 'all' ? emptySel() : allSel());

/** The request the API expects. Sub-sitemaps with nothing ticked are left out. */
export function toSelection(sel: Record<string, Sel>): SitemapSelection[] {
  const out: SitemapSelection[] = [];
  for (const [sitemap, s] of Object.entries(sel)) {
    const state = selState(s);
    if (state === 'none') continue;
    if (s.all) out.push(s.excluded.size ? { sitemap, mode: 'except', urls: [...s.excluded] } : { sitemap, mode: 'all' });
    else out.push({ sitemap, mode: 'only', urls: [...s.included] });
  }
  return out;
}

/** Rebuilds the ticks from a saved selection (what was chosen last time). */
export function fromSelection(saved: SitemapSelection[]): Record<string, Sel> {
  const out: Record<string, Sel> = {};
  for (const s of saved) {
    out[s.sitemap] =
      s.mode === 'all' ? allSel() : s.mode === 'except' ? { all: true, included: new Set(), excluded: new Set(s.urls ?? []) } : { all: false, included: new Set(s.urls ?? []), excluded: new Set() };
  }
  return out;
}

/** Sub-sitemaps ticked by default: the ones that carry real content about the company. */
export const DEFAULT_ON = new Set(['page', 'post', 'case_studies', 'ebook', 'webinar', 'event', 'news', 'press_releases']);

export function kindLabel(kind: string): string {
  const spaced = kind.replace(/[_-]+/g, ' ').trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : 'Pages';
}

/** "https://www.example.com/blog/post/" -> "/blog/post/" */
export function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + u.search || '/';
  } catch {
    return url;
  }
}
