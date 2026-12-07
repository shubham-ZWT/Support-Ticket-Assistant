import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerQuestion } from '../src/chat/answer';
import { forCustomer, pickSources, pickSuggestions, withUtm } from '../src/chat/links';
import { storeWebDocument } from '../src/crawl/store';
import { prisma } from '../src/db/prisma';
import { withTenant } from '../src/db/tenantContext';
import { checkOutput, type VerifiedCitation } from '../src/guardrails/outputChecks';
import { chunkMarkdown } from '../src/ingest/chunker';
import { getEmbeddingProvider } from '../src/llm/embeddings';
import type { RelatedPage, RetrievedChunk } from '../src/retrieval/types';
import { createTenant } from '../src/tenants/tenant.service';
import { classification, FakeLlm, generation, supported } from './helpers/fakeLlm';

// ---------------------------------------------------------------------------
// Pure link logic
// ---------------------------------------------------------------------------

const page = (id: string, similarity: number, over: Partial<RelatedPage> = {}): RelatedPage => ({
  documentId: id, title: `Page ${id}`, url: `https://acme.com/${id}`, kind: 'post', summary: null, similarity, ...over,
});

describe('suggestions', () => {
  const base = { excludeDocumentIds: new Set<string>(), threshold: 0.3, topSimilarity: 0.8 };

  it('keeps only pages close to the best match, and never one already cited', () => {
    const related = [page('a', 0.8), page('b', 0.75), page('c', 0.6), page('d', 0.2)];
    expect(pickSuggestions({ ...base, related, excludeDocumentIds: new Set(['a']) }).map((s) => s.title)).toEqual(['Page b']);
    // 0.6 is below top (0.8) minus the margin; 0.2 is below the threshold.
  });

  it('never goes below the tenant threshold, even if everything is weak', () => {
    expect(pickSuggestions({ ...base, related: [page('a', 0.25)], threshold: 0.4, topSimilarity: 0.25 })).toEqual([]);
  });

  it('limits the list, skips job listings and repeated addresses, and trims descriptions', () => {
    const related = [
      page('a', 0.8), page('b', 0.79), page('c', 0.78), page('d', 0.77),
      page('j', 0.79, { kind: 'careers' }),
      page('dup', 0.79, { url: 'https://acme.com/a' }),
    ];
    const out = pickSuggestions({ ...base, related });
    expect(out).toHaveLength(3);
    expect(out.map((s) => s.kind)).not.toContain('careers');
    expect(new Set(out.map((s) => s.url)).size).toBe(out.length);
    const long = pickSuggestions({ ...base, related: [page('a', 0.8, { summary: `${'word '.repeat(100)}` })] });
    expect(long[0]!.description!.length).toBeLessThanOrEqual(200);
  });
});

describe('sources', () => {
  const chunk = (id: string, doc: string, url: string | null): RetrievedChunk =>
    ({ id, documentId: doc, documentTitle: `Doc ${doc}`, documentUrl: url, documentKind: 'post', documentFilename: 'x', headingPath: '', text: 't', tokenCount: 1, similarity: 0.5, vectorRank: 1, keywordRank: 1, fusedScore: 1 }) as RetrievedChunk;
  const cite = (chunkId: string): VerifiedCitation => ({ sourceId: 'S1', chunkId, documentTitle: 'x', section: '', quote: 'q' });

  it('lists each cited page once, in citation order, and skips documents without a web address', () => {
    const chunks = [chunk('c1', 'd1', 'https://acme.com/one'), chunk('c2', 'd1', 'https://acme.com/one'), chunk('c3', 'd2', null), chunk('c4', 'd3', 'https://acme.com/three')];
    const out = pickSources([cite('c4'), cite('c1'), cite('c2'), cite('c3')], chunks);
    expect(out.map((s) => s.url)).toEqual(['https://acme.com/three', 'https://acme.com/one']);
  });
});

describe('tagging links for the customer', () => {
  it('adds utm parameters, keeps existing query strings, and leaves odd schemes alone', () => {
    expect(withUtm('https://acme.com/a')).toBe('https://acme.com/a?utm_source=support_assistant&utm_medium=chat');
    expect(withUtm('https://acme.com/a?x=1')).toContain('x=1&utm_source=support_assistant');
    expect(withUtm('https://acme.com/a?utm_source=mine')).toContain('utm_source=mine');
    expect(withUtm('javascript:alert(1)')).toBe('javascript:alert(1)');
    expect(forCustomer({ sources: [{ title: 't', url: 'https://acme.com/a', kind: null }], suggestions: [] }).sources[0]!.url).toContain('utm_medium=chat');
  });
});

describe('the answer may not contain made-up links', () => {
  const src = { id: 'S1', chunk: { text: 'Visit https://store.acme.com/ to buy plugins.', documentTitle: 'D', headingPath: '', id: 'c' } } as never;
  const gen = (answer: string) => generation({ answer, citations: [{ source: 'S1', quote: 'Visit https://store.acme.com/ to buy plugins' }] });

  it('accepts an address that appears in the sources and rejects one that does not', () => {
    expect(checkOutput(gen('You can buy plugins at https://store.acme.com/.'), [src], '').ok).toBe(true);
    const bad = checkOutput(gen('Read https://evil.example/phish for details.'), [src], '');
    expect(bad.ok).toBe(false);
    expect(bad.problems.join(' ')).toMatch(/link that is not in the sources/);
    expect(checkOutput(gen('See www.invented-docs.io/guide'), [src], '').ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// A whole chat turn over crawled pages
// ---------------------------------------------------------------------------

const cfg = {
  tone: 'friendly', instructions: '', language: 'en', alwaysEscalate: ['chargeback'],
  coverageThreshold: 0.1, // the offline test embedder scores relevant text ~0.15-0.4 and unrelated text near 0
  confidenceThreshold: 0.7,
  fallbackMessage: "I couldn't find this in our help documentation, so I'm passing you to our team.", // the platform default
};
const suffix = Date.now().toString(36);
let tenantId: string;

const PAGES = [
  { url: 'https://acme.com/blog/rate-limits', kind: 'post', title: 'API rate limits', summary: 'How the API limits requests.', md: '# API rate limits\n\n## Limits\n\nThe API allows one hundred requests per minute per key. When you exceed the limit the API answers with HTTP 429 Too Many Requests. Use exponential backoff and retry after the delay given in the Retry-After header.' },
  { url: 'https://acme.com/blog/backoff-guide', kind: 'post', title: 'Retry and backoff guide', summary: 'Retry strategies for failed API requests.', md: '# Retry and backoff guide\n\n## Backoff\n\nWhen API requests fail with HTTP 429, retry with exponential backoff and jitter. Wait longer after each failed request and respect the Retry-After header from the API.' },
  { url: 'https://acme.com/careers/api-engineer', kind: 'careers', title: 'API engineer job', summary: null, md: '# API engineer job\n\n## Role\n\nWe are hiring an engineer to work on API rate limits, HTTP 429 handling, exponential backoff and the Retry-After header for requests per minute.' },
  { url: 'https://acme.com/blog/cafeteria-menu', kind: 'post', title: 'Office cafeteria menu', summary: 'Lunch options.', md: '# Office cafeteria menu\n\n## Lunch\n\nThe cafeteria serves soup, salad and sandwiches every weekday between noon and two in the afternoon, with vegetarian options.' },
];
const QUESTION = 'my API requests keep getting HTTP 429, how should I retry with exponential backoff and the Retry-After header?';

/** Cites the first sentence of whatever source comes first, so the quote is always verbatim. */
const citeFirstSource = () => (req: { messages: { role: string; content: unknown }[] }) => {
  const last = [...req.messages].reverse().find((m) => m.role === 'user')!;
  const text = String(last.content);
  const body = text.match(/<source id="S1"[^\n]*>\n([\s\S]*?)\n<\/source>/)![1]!;
  const quote = body.replace(/\s+/g, ' ').split(' ').slice(0, 14).join(' ');
  return generation({ answer: 'Retry with exponential backoff and honour the Retry-After header.', citations: [{ source: 'S1', quote }] });
};

beforeAll(async () => {
  tenantId = (await createTenant({ name: 'Acme', slug: `links-${suffix}`, config: cfg })).tenant.id;
  const source = await withTenant(tenantId, (tx) => tx.kbSource.create({ data: { tenantId, type: 'sitemap', name: 'acme.com' } }));
  const provider = getEmbeddingProvider();
  for (const p of PAGES) {
    const chunks = chunkMarkdown(p.md, p.title);
    const vectors = await provider.embedDocuments(chunks.map((c) => c.contextText));
    await storeWebDocument(tenantId, source.id, {
      externalId: p.url, url: p.url, canonicalUrl: p.url, kind: p.kind, title: p.title, summary: p.summary,
      lastmod: null, publishedAt: null, contentHash: `h-${p.url}`, chunks, vectors, model: provider.model,
    });
  }
});
afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  await prisma.$disconnect();
});

describe('links in a chat answer', () => {
  it('links the page the answer came from, suggests a different relevant page, and never suggests the cited page, a job post, or an unrelated page', async () => {
    const llm = new FakeLlm({ classify: () => classification(), generate: citeFirstSource(), ground: () => supported });
    const r = await answerQuestion(tenantId, QUESTION, { llm });

    expect(r.action).toBe('answer');
    expect(r.links.sources.length).toBeGreaterThanOrEqual(1);
    const cited = new Set(r.links.sources.map((s) => s.url));
    for (const url of cited) expect(PAGES.map((p) => p.url)).toContain(url); // every address comes from the database

    const suggested = r.links.suggestions.map((s) => s.url);
    for (const url of suggested) expect(cited.has(url)).toBe(false);
    expect(suggested).not.toContain('https://acme.com/careers/api-engineer');
    expect(suggested).not.toContain('https://acme.com/blog/cafeteria-menu');
    // One of the two relevant blog pages is the source; the other is the suggestion.
    const blogs = ['https://acme.com/blog/rate-limits', 'https://acme.com/blog/backoff-guide'];
    expect(blogs.filter((u) => !cited.has(u))).toEqual(expect.arrayContaining(suggested));
    expect(suggested).toHaveLength(1);
    expect(r.links.suggestions[0]!.description).toBeTruthy();
  });

  it('offers the relevant pages as reading (but cites none) when a draft could not be verified', async () => {
    const llm = new FakeLlm({
      classify: () => classification(),
      generate: citeFirstSource(),
      ground: () => ({ supported: false, unsupported_claims: ['something the page does not say'] }),
    });
    const r = await answerQuestion(tenantId, QUESTION, { llm });
    expect(r.action).toBe('escalate');
    expect(r.escalation?.reason).toBe('failed_grounding');
    expect(r.links.sources).toEqual([]);
    expect(r.links.suggestions.length).toBeGreaterThan(0);
  });

  it('suggests nothing when the model has judged the pages unable to answer (that would contradict it)', async () => {
    const llm = new FakeLlm({
      classify: () => classification(),
      generate: () => generation({ answerable: false, answer: '', citations: [], confidence: 0.2 }),
    });
    const r = await answerQuestion(tenantId, QUESTION, { llm });
    expect(r.escalation?.reason).toBe('kb_does_not_answer');
    expect(r.links).toEqual({ sources: [], suggestions: [] });
  });

  it('attaches no links to a sensitive-topic hand-off, and tells the customer plainly that a person will follow up', async () => {
    const llm = new FakeLlm({ classify: () => classification({ escalation_topic: 'chargeback', priority: 'urgent' }) });
    const r = await answerQuestion(tenantId, 'I will file a chargeback and sue you over HTTP 429 errors', { llm });
    expect(r.escalation?.reason).toBe('sensitive_topic');
    expect(r.links).toEqual({ sources: [], suggestions: [] });
    expect(r.reply).toMatch(/needs a person's attention/);
    expect(r.reply).not.toMatch(/couldn't find this in our help documentation/);
  });

  it("keeps a tenant's own hand-off message", async () => {
    const t = await createTenant({ name: 'Own', slug: `own-${suffix}`, config: { ...cfg, fallbackMessage: 'Our team will email you within the hour.' } });
    try {
      const llm = new FakeLlm({ classify: () => classification({ escalation_topic: 'chargeback' }) });
      const r = await answerQuestion(t.tenant.id, 'chargeback incoming', { llm });
      expect(r.reply).toBe('Our team will email you within the hour.');
    } finally {
      await prisma.tenant.deleteMany({ where: { id: t.tenant.id } });
    }
  });
});
