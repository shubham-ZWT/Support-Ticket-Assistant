import { Readability } from '@mozilla/readability';
import { JSDOM, VirtualConsole } from 'jsdom';
import TurndownService from 'turndown';

/**
 * Turns a web page into the same thing every other source produces: a title and clean Markdown.
 *
 * Pages are mostly chrome (menus, footers, banners, "related posts"). Readability finds the article; when it cannot
 * (marketing pages built with page builders rarely look like articles) we fall back to <main>, <article> or the body
 * with the obvious chrome removed. Scripts never run: JSDOM only parses.
 */

export interface ExtractedPage {
  title: string;
  description: string | null;
  canonicalUrl: string | null;
  publishedAt: Date | null;
  markdown: string;
  wordCount: number;
  /** The page asks not to be indexed (<meta name="robots" content="noindex">). We respect that. */
  noindex: boolean;
  method: 'readability' | 'container' | 'body';
}

const NOISE = [
  'script', 'style', 'noscript', 'template', 'iframe', 'svg', 'canvas', 'form', 'button', 'select', 'input', 'textarea',
  'nav', 'footer', 'aside', '[role="navigation"]', '[role="banner"]', '[role="complementary"]', '[role="contentinfo"]', '[role="dialog"]',
  '[class*="cookie" i]', '[id*="cookie" i]', '[class*="consent" i]', '[class*="popup" i]', '[class*="modal" i]',
  '[class*="breadcrumb" i]', '[class*="share" i]', '[class*="social" i]', '[class*="sidebar" i]', '[class*="newsletter" i]',
  '[class*="related" i]', '[aria-hidden="true"]', '.screen-reader-text', '.skip-link',
];

const words = (text: string) => (text.match(/\S+/g) ?? []).length;

/**
 * The element that holds the bulk of the page's text: from the body, keep stepping into a child that still holds at
 * least 85% of its parent's words. Unlike Readability (which can lock onto one small block of a long page) this
 * follows where the words actually are, whatever the site's markup or class names.
 */
function dominantContainer(root: Element): Element {
  let cur = root;
  for (;;) {
    const total = words(cur.textContent ?? '');
    const next = Array.from(cur.children).find((c) => words(c.textContent ?? '') >= total * 0.85);
    if (!next) return cur;
    cur = next;
  }
}

function buildTurndown() {
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' });
  td.remove(['script', 'style', 'noscript', 'iframe', 'video', 'audio', 'button'] as (keyof HTMLElementTagNameMap)[]);
  // Images carry no text we can search (alt text is usually a filename); turndown's built-in image rule would win over remove().
  td.addRule('noImages', { filter: ['img', 'picture', 'source'], replacement: () => '' });
  // Link targets only bloat chunks (and a model could be tempted to repeat them): keep the visible text.
  td.addRule('plainLinks', { filter: 'a', replacement: (content) => content });
  // Tables: turndown has no table support. Rows become "cell | cell" lines so the facts stay together.
  td.addRule('tableRow', {
    filter: 'tr',
    replacement: (_c, node) => {
      const cells = Array.from((node as HTMLElement).querySelectorAll('th,td')).map((c) => (c.textContent ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
      return cells.length ? `\n${cells.join(' | ')}\n` : '';
    },
  });
  td.addRule('tableParts', { filter: ['table', 'thead', 'tbody', 'tfoot', 'td', 'th'], replacement: (content) => content });
  return td;
}

const meta = (doc: Document, ...selectors: string[]): string | null => {
  for (const sel of selectors) {
    const v = doc.querySelector(sel)?.getAttribute('content')?.trim();
    if (v) return v;
  }
  return null;
};

function cleanTitle(doc: Document): string {
  const og = meta(doc, 'meta[property="og:title"]');
  const h1 = doc.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim();
  const t = doc.querySelector('title')?.textContent?.replace(/\s+/g, ' ').trim();
  // "Page name | Site name" and "Page name - Site name": keep the page name.
  const trimSite = (s: string) => s.split(/\s+[|–—-]\s+/)[0]!.trim();
  return (h1 && h1.length <= 200 ? h1 : '') || (og ? trimSite(og) : '') || (t ? trimSite(t) : '') || 'Untitled page';
}

function parseDate(v: string | null | undefined): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function extractPage(html: string, pageUrl: string): ExtractedPage {
  const dom = new JSDOM(html, { url: pageUrl, virtualConsole: new VirtualConsole() }); // no scripts, no subresources, silent
  try {
    const doc = dom.window.document;

    const title = cleanTitle(doc);
    const description = meta(doc, 'meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]');
    const noindex = /noindex/i.test(meta(doc, 'meta[name="robots"]', 'meta[name="googlebot"]') ?? '');
    const canonicalUrl = doc.querySelector('link[rel="canonical"]')?.getAttribute('href')?.trim() || null;
    const publishedAt = parseDate(
      meta(doc, 'meta[property="article:published_time"]', 'meta[itemprop="datePublished"]', 'meta[name="date"]') ??
        doc.querySelector('time[datetime]')?.getAttribute('datetime') ??
        null,
    );

    // Site headers repeat on every page, but an <article><header> holds the post's own title: keep those.
    for (const sel of NOISE) for (const el of Array.from(doc.querySelectorAll(sel))) el.remove();
    for (const el of Array.from(doc.querySelectorAll('header'))) if (!el.closest('article, main')) el.remove();

    const td = buildTurndown();
    let contentHtml: string | null = null;
    let method: ExtractedPage['method'] = 'body';

    const bodyEl = doc.body;
    const container = bodyEl ? dominantContainer(bodyEl) : null;
    const containerWords = container ? words(container.textContent ?? '') : 0;

    let readabilityHtml: string | null = null;
    let readabilityWords = 0;
    try {
      const article = new Readability(doc.cloneNode(true) as Document, { charThreshold: 200, keepClasses: false }).parse();
      if (article?.content) {
        readabilityHtml = article.content;
        readabilityWords = words(article.textContent ?? '');
      }
    } catch {
      // fall through to the container
    }

    // Readability gives the cleanest result when it found the whole article. When it kept much less than the page's
    // main container holds (it can lock onto one block of a long page), trust the container instead.
    if (readabilityHtml && readabilityWords >= 80 && readabilityWords >= containerWords * 0.6) {
      contentHtml = readabilityHtml;
      method = 'readability';
    } else if (container && containerWords >= 40) {
      contentHtml = container.innerHTML;
      method = 'container';
    } else {
      contentHtml = bodyEl?.innerHTML ?? '';
      method = 'body';
    }

    let markdown = td.turndown(contentHtml);
    markdown = markdown
      .split('\n')
      .map((l) => l.replace(/[ \t]+$/g, ''))
      .filter((l, i, a) => !(l.trim() !== '' && l === a[i - 1])) // collapse repeated identical lines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (!/^#\s/.test(markdown)) markdown = `# ${title}\n\n${markdown}`;
    return { title, description, canonicalUrl, publishedAt, markdown, wordCount: words(markdown), noindex, method };
  } finally {
    dom.window.close();
  }
}
