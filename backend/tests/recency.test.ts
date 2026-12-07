import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerQuestion } from '../src/chat/answer';
import { generationUser } from '../src/chat/prompts';
import { storeWebDocument } from '../src/crawl/store';
import { prisma } from '../src/db/prisma';
import { withTenant } from '../src/db/tenantContext';
import { chunkMarkdown } from '../src/ingest/chunker';
import { getEmbeddingProvider } from '../src/llm/embeddings';
import { detectRecency, recencyNote } from '../src/retrieval/recency';
import { retrieve } from '../src/retrieval/retrieve';
import { createTenant } from '../src/tenants/tenant.service';
import { classification, FakeLlm, generation, supported } from './helpers/fakeLlm';

describe('detecting a "latest X" question', () => {
  it.each([
    ['Which was our latest event?', 'event'],
    ['what is the most recent webinar', 'webinar'],
    ['Show me the newest blog post', 'post'],
    ['Which ebook did you publish last?', 'ebook'],
    ['any recent case study?', 'case_studies'],
    ['What is the latest news?', 'news'],
    ['latest press release please', 'press_releases'],
  ])('%s -> %s', (q, kind) => {
    expect(detectRecency(q)).toMatchObject({ kind });
  });

  it.each([
    ['provide me the list of past 5 event', 'event', 5, 5],
    ['list the last three blog posts', 'post', 3, 3],
    ['show me the 4 most recent webinars', 'webinar', 4, 4],
    ['what were our previous events?', 'event', 5, null], // plural, no number: a handful
    ['which was the latest event?', 'event', 3, null], // singular: a few to compare
    ['list the past 50 events', 'event', 10, 50], // capped
  ])('%s -> %s, %i pages (asked %s)', (q, kind, count, asked) => {
    expect(detectRecency(q)).toEqual({ kind, count, asked, list: expect.any(Boolean) });
  });

  it('wants a list for a plural or a number above one, and a single description for "the latest event"', () => {
    expect(detectRecency('provide me list of past 5 events')?.list).toBe(true);
    expect(detectRecency('what are the latest events')?.list).toBe(true);
    expect(detectRecency('which was the latest event?')?.list).toBe(false);
    expect(detectRecency('show the last 1 event')?.list).toBe(false);
  });

  it('stays an ordinary search without both a recency word and a kind of page', () => {
    expect(detectRecency('What is your latest pricing?')).toBeNull(); // recency, but no kind
    expect(detectRecency('How do I book an event for my team?')).toBeNull(); // kind, but no recency
    expect(detectRecency('Tell me about ZPL Cricket')).toBeNull();
  });
});

const cfg = { tone: 't', instructions: '', language: 'en', alwaysEscalate: [], coverageThreshold: 0.95, confidenceThreshold: 0.7, fallbackMessage: 'f' };
const suffix = Date.now().toString(36);
let tenantId: string;

// Deliberately NOT in date order, and the newest page is the one that looks LEAST like the question.
const EVENTS = [
  { slug: 'sports-day-2019', title: 'Sports Day 2019: our latest event of cricket and games', published: '2019-05-01', md: 'Our latest event was a sports day with cricket, games and a team lunch for everyone at the office.' },
  { slug: 'annual-party-2024', title: 'Annual Party 2024', published: '2024-12-10', md: 'The annual party brought the whole team together for dinner, music and awards on a December evening.' },
  { slug: 'anniversary-2026', title: 'Anniversary Celebration 2026', published: '2026-11-16', md: 'We marked our twenty third anniversary with a festive lunch, a puja ceremony and decorations across the office floors.' },
  { slug: 'trip-2025', title: 'Team Trip 2025', published: '2025-11-08', md: 'The team travelled together to the hills for three days of hiking, bonfires and board games.' },
];
const OTHER = { slug: 'rate-limits', title: 'API rate limits', md: 'The API allows one hundred requests per minute per key and answers HTTP 429 when you exceed it.' };

beforeAll(async () => {
  tenantId = (await createTenant({ name: 'Acme', slug: `recency-${suffix}`, config: cfg })).tenant.id;
  const source = await withTenant(tenantId, (tx) => tx.kbSource.create({ data: { tenantId, type: 'sitemap', name: 'acme.com' } }));
  const provider = getEmbeddingProvider();
  const add = async (kind: string, p: { slug: string; title: string; md: string; published?: string }) => {
    const chunks = chunkMarkdown(`# ${p.title}\n\n## Details\n\n${p.md}`, p.title);
    const vectors = await provider.embedDocuments(chunks.map((c) => c.contextText));
    await storeWebDocument(tenantId, source.id, {
      externalId: `https://acme.com/${kind}/${p.slug}`, url: `https://acme.com/${kind}/${p.slug}`, canonicalUrl: null, kind, title: p.title, summary: null,
      lastmod: null, publishedAt: p.published ? new Date(p.published) : null, contentHash: `h-${p.slug}`, chunks, vectors, model: provider.model,
    });
  };
  for (const e of EVENTS) await add('event', e);
  await add('post', OTHER);
});
afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  await prisma.$disconnect();
});

describe('retrieval for "the latest event"', () => {
  it('returns the newest pages of that kind by publish date, whatever they resemble, newest first', async () => {
    const r = await retrieve(tenantId, 'Which was our latest event?');
    expect(r.recency?.kind).toBe('event');
    expect(r.recency?.pages.map((p) => p.title)).toEqual(['Anniversary Celebration 2026', 'Team Trip 2025', 'Annual Party 2024']);
    expect([...new Set(r.chunks.map((c) => c.documentTitle))]).toEqual(['Anniversary Celebration 2026', 'Team Trip 2025', 'Annual Party 2024']);
    expect(r.chunks[0]!.documentPublishedAt?.slice(0, 10)).toBe('2026-11-16');
    // The 2019 page looks most like the question and would win a similarity search: it must NOT be what comes back.
    expect(r.chunks.map((c) => c.documentTitle)).not.toContain('Sports Day 2019: our latest event of cricket and games');
    expect(r.coverage.covered).toBe(true); // even at a coverage threshold no passage could reach
  });

  it('"the past 3 events" returns that many pages, and a number larger than the site has says so honestly', async () => {
    const three = await retrieve(tenantId, 'list the past 3 events');
    expect(three.recency?.pages).toHaveLength(3);

    const ten = await retrieve(tenantId, 'list the past 10 events');
    expect(ten.recency?.pages.map((p) => p.title)).toEqual(['Anniversary Celebration 2026', 'Team Trip 2025', 'Annual Party 2024', 'Sports Day 2019: our latest event of cricket and games']);
    expect(ten.recency?.requested).toBe(10);
    // Every page keeps at least one passage, even under a tiny context budget.
    const tight = await retrieve(tenantId, 'list the past 10 events', { maxContextTokens: 1 });
    expect(new Set(tight.chunks.map((c) => c.documentTitle)).size).toBe(4);
    expect(recencyNote('event', ten.recency!.pages, 10)).toContain('asked for 10, but the website has only 4');
    expect(recencyNote('event', ten.recency!.pages)).not.toContain('asked for');
  });

  it('a question without a recency word is an ordinary similarity search', async () => {
    const r = await retrieve(tenantId, 'tell me about the sports day with cricket and games');
    expect(r.recency).toBeNull();
    expect(r.chunks[0]!.documentTitle).toContain('Sports Day 2019');
  });

  it('falls back to a normal search when the site has no pages of that kind', async () => {
    const r = await retrieve(tenantId, 'What was the most recent webinar?');
    expect(r.recency).toBeNull();
  });
});

describe('a list of the newest pages is built in code', () => {
  it('"list the past 3 events" is answered from the database with no generation call, newest first, with every page linked', async () => {
    const llm = new FakeLlm({ classify: () => classification() });
    const r = await answerQuestion(tenantId, 'list the past 3 events', { llm });
    expect(r.action).toBe('answer');
    expect(llm.count('generate')).toBe(0);
    expect(llm.count('ground')).toBe(0);
    const titles = [...r.reply.matchAll(/^\d\. \*\*(.+?)\*\*/gm)].map((m) => m[1]);
    expect(titles).toEqual(['Anniversary Celebration 2026', 'Team Trip 2025', 'Annual Party 2024']);
    expect(r.links.sources.map((s) => s.url)).toEqual(['https://acme.com/event/anniversary-2026', 'https://acme.com/event/trip-2025', 'https://acme.com/event/annual-party-2024']);
    expect(r.reply).toContain('(published 16 Nov 2026)');
  });

  it('asking for more than the site has says how many there are', async () => {
    const r = await answerQuestion(tenantId, 'list the past 10 events', { llm: new FakeLlm({ classify: () => classification() }) });
    expect(r.reply).toContain('You asked for 10, but that is all we have published.');
    expect(r.links.sources).toHaveLength(4);
  });

  it('a question about one event still goes through the model', async () => {
    const llm = new FakeLlm({ classify: () => classification(), generate: () => generation({ answerable: false, answer: '', citations: [], confidence: 0.2 }) });
    await answerQuestion(tenantId, 'Which was our latest event?', { llm });
    expect(llm.count('generate')).toBe(1);
  });
});

describe('what the model and the fact-checker are shown', () => {
  it('shows each source its page and publish date, says the pages are the most recent, and lets the judge see the same', async () => {
    const llm = new FakeLlm({
      classify: () => classification(),
      generate: (req) => {
        const prompt = String([...req.messages].reverse().find((m) => m.role === 'user')!.content);
        const first = prompt.match(/<source id="S1"[^\n]*>\n([\s\S]*?)\n<\/source>/)![1]!;
        const quote = first.replace(/\s+/g, ' ').split(' ').slice(0, 12).join(' ');
        return generation({ answer: 'The most recent event was the Anniversary Celebration, published on 16 November 2026.', citations: [{ source: 'S1', quote }] });
      },
      ground: () => supported,
    });
    const r = await answerQuestion(tenantId, 'Which was our latest event?', { llm });
    expect(r.action).toBe('answer');

    const genPrompt = String(llm.calls.find((c) => c.purpose === 'generate')!.messages.at(-1)!.content);
    expect(genPrompt).toMatch(/<selection_note>[\s\S]*most recently published "event" pages on the website, newest first/);
    expect(genPrompt).toMatch(/<source id="S1"[^\n]*published="2026-11-16"/);
    expect(genPrompt.indexOf('published="2026-11-16"')).toBeLessThan(genPrompt.indexOf('published="2025-11-08"'));

    const judgePrompt = String(llm.calls.find((c) => c.purpose === 'ground')!.messages.at(-1)!.content);
    expect(judgePrompt).toContain('Page: "Anniversary Celebration 2026" (published 2026-11-16)');
    expect(judgePrompt).toMatch(/<note>[\s\S]*most recently published/);
  });

  it('adds no selection note, and no date, when the sources are not date-selected web pages', () => {
    const src = { id: 'S1', chunk: { documentTitle: 'Handbook', headingPath: 'Refunds', text: 'Refunds take five days.' } } as never;
    const prompt = generationUser('how long do refunds take?', [src]);
    expect(prompt).not.toContain('<selection_note>');
    expect(prompt).not.toContain('published=');
    expect(generationUser('q', [src], undefined, undefined, 'a note')).toContain(['<selection_note>', 'a note', '</selection_note>'].join('\n'));
  });
});
