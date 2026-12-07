import { beforeEach, describe, expect, it, vi } from 'vitest';
import { extractPage } from '../src/crawl/extract';
import { isAllowed, parseRobots } from '../src/crawl/robots';
import { assertAllowedUrl, FetchBlockedError, isForbiddenAddress } from '../src/crawl/safeFetch';
import { hostKey, kindFromSitemapUrl, parseSitemapXml, sameSite } from '../src/crawl/sitemap';
import { globToRegExp, matchesAny, normalizeUrl } from '../src/crawl/urls';

// ---------------------------------------------------------------------------
// Sitemaps
// ---------------------------------------------------------------------------

describe('sitemap parsing', () => {
  it('reads a sitemap index', () => {
    const r = parseSitemapXml(`<?xml version="1.0"?>
      <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <sitemap><loc>https://x.com/post-sitemap.xml</loc><lastmod>2026-12-01T05:37:48+00:00</lastmod></sitemap>
        <sitemap><loc>https://x.com/page-sitemap.xml</loc></sitemap>
      </sitemapindex>`);
    expect(r.type).toBe('index');
    expect(r.entries).toEqual([
      { loc: 'https://x.com/post-sitemap.xml', lastmod: '2026-12-01T05:37:48+00:00' },
      { loc: 'https://x.com/page-sitemap.xml', lastmod: null },
    ]);
  });

  it('reads a urlset, including a single <url> and entity-escaped addresses', () => {
    const one = parseSitemapXml('<urlset><url><loc>https://x.com/a?x=1&amp;y=2</loc></url></urlset>');
    expect(one.type).toBe('urlset');
    expect(one.entries).toEqual([{ loc: 'https://x.com/a?x=1&y=2', lastmod: null }]);
  });

  it('refuses files that are not sitemaps', () => {
    expect(() => parseSitemapXml('<html><body>hi</body></html>')).toThrow(/not a sitemap/);
    expect(() => parseSitemapXml('this is not xml <<<')).toThrow();
  });

  it('does not expand XML entities (no entity-expansion tricks)', () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE z [<!ENTITY a "AAAAAAAAAA"><!ENTITY b "&a;&a;&a;&a;&a;&a;">]><urlset><url><loc>https://x.com/&b;</loc></url></urlset>`;
    const r = parseSitemapXml(bomb);
    expect(r.entries[0]!.loc.length).toBeLessThan(40);
  });

  it('names the kind of content from the sitemap file', () => {
    expect(kindFromSitemapUrl('https://x.com/post-sitemap.xml')).toBe('post');
    expect(kindFromSitemapUrl('https://x.com/case_studies-sitemap.xml')).toBe('case_studies');
    expect(kindFromSitemapUrl('https://x.com/press_releases-sitemap2.xml')).toBe('press_releases');
    expect(kindFromSitemapUrl('https://x.com/wp-sitemap-posts-product-1.xml')).toBe('product');
    expect(kindFromSitemapUrl('https://x.com/sitemap.xml')).toBe('page');
  });

  it('treats www and non-www as the same site, and nothing else', () => {
    expect(sameSite('https://www.x.com/a', 'https://x.com/b')).toBe(true);
    expect(sameSite('https://x.com/a', 'https://evil.com/b')).toBe(false);
    expect(sameSite('https://x.com.evil.com/a', 'https://x.com/b')).toBe(false);
    expect(hostKey('https://WWW.Example.com/x')).toBe('example.com');
  });
});

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

describe('url helpers', () => {
  it('normalises so one page has one identity', () => {
    expect(normalizeUrl('https://X.com/a/?utm_source=n&b=2#top')).toBe('https://x.com/a/?b=2');
    expect(normalizeUrl('https://x.com:443/a?fbclid=1')).toBe('https://x.com/a');
    expect(normalizeUrl('https://x.com/a')).toBe(normalizeUrl('https://x.com/a#frag'));
  });

  it('matches exclusion globs against the path', () => {
    const g = ['/tag/*', '/privacy-policy/'].map(globToRegExp);
    expect(matchesAny('https://x.com/tag/seo/', g)).toBe(true);
    expect(matchesAny('https://x.com/privacy-policy/', g)).toBe(true);
    expect(matchesAny('https://x.com/blog/tag-line/', g)).toBe(false);
    expect(matchesAny('https://x.com/anything', [])).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// robots.txt
// ---------------------------------------------------------------------------

describe('robots.txt', () => {
  const policy = (txt: string) => parseRobots(txt, 'supportassistantbot');

  it('uses the group for our crawler over *, and the longest matching rule wins', () => {
    const p = policy(`User-agent: *\nDisallow: /\n\nUser-agent: SupportAssistantBot\nDisallow: /private/\nAllow: /private/public/`);
    expect(isAllowed(p, '/blog/')).toBe(true);
    expect(isAllowed(p, '/private/x')).toBe(false);
    expect(isAllowed(p, '/private/public/x')).toBe(true);
  });

  it('falls back to * and supports wildcards, $ anchors and crawl-delay', () => {
    const p = policy(`User-agent: *\nDisallow: /*.pdf$\nDisallow: /search\nCrawl-delay: 5`);
    expect(isAllowed(p, '/files/a.pdf')).toBe(false);
    expect(isAllowed(p, '/files/a.pdf?x=1')).toBe(true);
    expect(isAllowed(p, '/search?q=1')).toBe(false);
    expect(isAllowed(p, '/about')).toBe(true);
    expect(p.crawlDelaySec).toBe(5);
  });

  it('allows everything when there are no rules, and nothing when robots.txt was unreachable', () => {
    expect(isAllowed(policy(''), '/anything')).toBe(true);
    expect(isAllowed(policy('User-agent: *\nDisallow:'), '/anything')).toBe(true);
    expect(isAllowed({ rules: [], crawlDelaySec: null, unavailable: true }, '/anything')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The fetch guard (a customer supplies these URLs: nothing internal may be reachable)
// ---------------------------------------------------------------------------

describe('fetch guard', () => {
  it.each([
    '127.0.0.1', '127.1.2.3', '10.0.0.5', '172.16.9.9', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '::1', 'fe80::1', 'fc00::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1', '224.0.0.1',
  ])('refuses the internal address %s', (ip) => {
    expect(isForbiddenAddress(ip)).toBe(true);
  });

  it.each(['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111'])('allows the public address %s', (ip) => {
    expect(isForbiddenAddress(ip)).toBe(false);
  });

  it.each([
    'http://localhost/x', 'http://app.localhost/x', 'http://127.0.0.1/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/',
    'http://10.1.2.3/', 'ftp://example.com/x', 'file:///etc/passwd', 'javascript:alert(1)', 'https://example.com:8443/', 'http://example.com:22/',
    'https://user:pass@example.com/', 'http://db.internal/', 'not a url',
  ])('refuses %s', (url) => {
    expect(() => assertAllowedUrl(url)).toThrow(FetchBlockedError);
  });

  it('accepts ordinary public http(s) URLs', () => {
    expect(assertAllowedUrl('https://www.example.com/a?b=1').hostname).toBe('www.example.com');
    expect(assertAllowedUrl('http://example.com/').protocol).toBe('http:');
  });
});

// ---------------------------------------------------------------------------
// Page extraction
// ---------------------------------------------------------------------------

const para = (n: number) => `Paragraph ${n} explains something specific about our services and how we deliver web projects for agencies around the world. `.repeat(2);

describe('page extraction', () => {
  const page = `<!doctype html><html><head>
    <title>How We Build | ExampleCo</title>
    <meta name="description" content="A short description.">
    <link rel="canonical" href="https://x.com/how-we-build/">
    <meta property="article:published_time" content="2024-03-05T10:00:00Z">
  </head><body>
    <header class="site-header"><nav><a href="/">Home</a><a href="/blog">Blog</a></nav></header>
    <div id="cookie-banner">We use cookies. Accept all.</div>
    <div class="wrap"><div class="article">
      <h1>How We Build</h1>
      <img src="a.png" alt="hero-image-file">
      ${[1, 2, 3, 4, 5, 6].map((n) => `<h2>Step ${n}</h2><p>${para(n)} <a href="https://x.com/more">Read more</a></p>`).join('')}
      <table><tr><th>Plan</th><th>Hours</th></tr><tr><td>Basic</td><td>40</td></tr></table>
    </div></div>
    <aside class="sidebar">Subscribe to our newsletter</aside>
    <footer>© ExampleCo. Privacy. Terms.</footer>
  </body></html>`;

  it('keeps the content and drops the chrome', () => {
    const r = extractPage(page, 'https://x.com/how-we-build/');
    expect(r.title).toBe('How We Build');
    expect(r.description).toBe('A short description.');
    expect(r.canonicalUrl).toBe('https://x.com/how-we-build/');
    expect(r.publishedAt?.toISOString()).toBe('2024-03-05T10:00:00.000Z');
    expect(r.markdown).toContain('Step 3');
    expect(r.markdown).toContain('Paragraph 6');
    expect(r.markdown).not.toMatch(/cookies|Subscribe to our newsletter|© ExampleCo|Home\s*Blog/);
    expect(r.noindex).toBe(false);
    expect(r.wordCount).toBeGreaterThan(150);
  });

  it('drops images and link targets, keeps link text, and turns table rows into lines', () => {
    const r = extractPage(page, 'https://x.com/how-we-build/');
    expect(r.markdown).not.toMatch(/!\[|\.png|https:\/\/x\.com\/more/);
    expect(r.markdown).toContain('Read more');
    expect(r.markdown).toContain('Plan | Hours');
    expect(r.markdown).toContain('Basic | 40');
  });

  it('starts with the page title as a heading', () => {
    expect(extractPage(page, 'https://x.com/').markdown.startsWith('# How We Build')).toBe(true);
  });

  it('flags pages that ask not to be indexed', () => {
    const r = extractPage(page.replace('<meta name="description"', '<meta name="robots" content="noindex, follow"><meta name="description"'), 'https://x.com/');
    expect(r.noindex).toBe(true);
  });

  it('does not lose most of a long page when Readability would lock onto a small block (the container fallback)', () => {
    // One short "feature" block that looks like an article, next to a much longer body of text with no article markup.
    const long = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<h2>Topic ${n}</h2><p>${para(n)}</p><p>${para(n + 20)}</p>`).join('');
    const html = `<html><head><title>Long page</title></head><body><div class="hero"><p>${para(0)}</p></div><div class="content-area">${long}</div></body></html>`;
    const r = extractPage(html, 'https://x.com/long/');
    expect(r.markdown).toContain('Topic 1');
    expect(r.markdown).toContain('Topic 10');
    expect(r.wordCount).toBeGreaterThan(600);
  });

  it('never runs scripts', () => {
    const html = `<html><head><title>T</title></head><body><main><p>${para(1)}</p><p>${para(2)}</p><script>document.body.innerHTML='HACKED'</script></main></body></html>`;
    const r = extractPage(html, 'https://x.com/');
    expect(r.markdown).not.toContain('HACKED');
    expect(r.markdown).toContain('Paragraph 1');
  });
});

// ---------------------------------------------------------------------------
// Planning a run from the ticks (what the tenant selected)
// ---------------------------------------------------------------------------

vi.mock('../src/crawl/sitemap', async (orig) => ({ ...(await orig<typeof import('../src/crawl/sitemap')>()), fetchSitemap: vi.fn() }));

describe('planning a crawl from the selection', () => {
  const root = 'https://www.x.com/sitemap.xml';
  const posts = 'https://www.x.com/post-sitemap.xml';
  const pages = 'https://www.x.com/page-sitemap.xml';
  const entries = (...paths: string[]) => paths.map((p) => ({ loc: `https://www.x.com${p}`, lastmod: '2026-01-02T00:00:00+00:00' }));

  beforeEach(async () => {
    const { fetchSitemap } = await import('../src/crawl/sitemap');
    vi.mocked(fetchSitemap).mockImplementation(async (url: string) => {
      if (url === posts) return { type: 'urlset', entries: [...entries('/blog/a/', '/blog/b/', '/blog/c/'), { loc: 'https://evil.com/steal', lastmod: null }, { loc: 'http://169.254.169.254/x', lastmod: null }] };
      if (url === pages) return { type: 'urlset', entries: entries('/about/', '/tag/seo/', '/blog/a/?utm_source=x') };
      throw new Error(`unexpected sitemap ${url}`);
    });
  });

  it('mode "all" takes every page, drops other sites and forbidden addresses, and de-duplicates', async () => {
    const { planUrls } = await import('../src/crawl/service');
    const plan = await planUrls(root, [{ sitemap: posts, mode: 'all' }, { sitemap: pages, mode: 'all' }], []);
    expect(plan.map((p) => new URL(p.url).pathname)).toEqual(['/blog/a/', '/blog/b/', '/blog/c/', '/about/', '/tag/seo/']); // /blog/a/?utm.. is the same page
    expect(plan.every((p) => p.url.startsWith('https://www.x.com/'))).toBe(true);
    expect(plan.find((p) => p.sitemapUrl === posts)?.kind).toBe('post');
  });

  it('mode "only" takes just the listed pages, "except" takes everything else', async () => {
    const { planUrls } = await import('../src/crawl/service');
    const only = await planUrls(root, [{ sitemap: posts, mode: 'only', urls: ['https://www.x.com/blog/b/'] }], []);
    expect(only.map((p) => new URL(p.url).pathname)).toEqual(['/blog/b/']);
    const except = await planUrls(root, [{ sitemap: posts, mode: 'except', urls: ['https://www.x.com/blog/b/'] }], []);
    expect(except.map((p) => new URL(p.url).pathname)).toEqual(['/blog/a/', '/blog/c/']);
  });

  it('applies exclusion patterns', async () => {
    const { planUrls } = await import('../src/crawl/service');
    const plan = await planUrls(root, [{ sitemap: pages, mode: 'all' }], ['/tag/*']);
    expect(plan.map((p) => new URL(p.url).pathname)).toEqual(['/about/', '/blog/a/']);
  });

  it('refuses a sitemap that belongs to another site', async () => {
    const { planUrls } = await import('../src/crawl/service');
    await expect(planUrls(root, [{ sitemap: 'https://evil.com/post-sitemap.xml', mode: 'all' }], [])).rejects.toThrow(/same site/);
  });
});
