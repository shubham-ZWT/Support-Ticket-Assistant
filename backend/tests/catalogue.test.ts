import { describe, expect, it } from 'vitest';
import { formatDate, pagesFromChunks, renderPageList, type CataloguePage } from '../src/chat/catalogue';
import { looksTruncated, trimToLastSentence } from '../src/guardrails/outputChecks';

const page = (n: number, over: Partial<CataloguePage> = {}): CataloguePage => ({
  documentId: `d${n}`, title: `Event ${n}`, url: `https://acme.com/e/${n}`, kind: 'event', publishedAt: `2026-0${n}-15T00:00:00Z`, summary: null, ...over,
});

describe('renderPageList', () => {
  it('lists the pages newest first, with dates and links, from stored facts only', () => {
    const r = renderPageList('event', [page(3), page(2), page(1, { summary: 'A day of games.' })]);
    expect(r.reply).toContain('Here are the 3 most recent events, newest first:');
    expect(r.reply).toContain('1. **Event 3** (published 15 Mar 2026)');
    expect(r.reply).toContain('3. **Event 1** (published 15 Jan 2026) – A day of games.');
    expect(r.reply).not.toContain('Event 3** (published 15 Mar 2026) –'); // no summary, no dangling dash
    expect(r.links.sources.map((s) => s.url)).toEqual(['https://acme.com/e/3', 'https://acme.com/e/2', 'https://acme.com/e/1']);
    expect(r.reply).not.toMatch(/https?:/);
  });

  it('says so when the site has fewer pages than the customer asked for', () => {
    const r = renderPageList('event', [page(2), page(1)], 5);
    expect(r.reply).toContain('Here are the 2 most recent events we have');
    expect(r.reply).toContain('You asked for 5, but that is all we have published.');
  });

  it('copes with a page that has no date, and clips a long summary to one line', () => {
    const r = renderPageList('post', [page(1, { publishedAt: null, summary: `Line one.\n${'x'.repeat(400)}` })]);
    expect(r.reply).toContain('1. **Event 1** – Line one.');
    expect(r.reply).not.toContain('published');
    expect(r.reply.split('\n').find((l) => l.startsWith('1.'))!.length).toBeLessThan(260);
    expect(r.reply).toContain('blog posts');
  });
});

describe('clipping a long summary', () => {
  it('ends on a whole word, never mid-word', () => {
    const summary = 'ZealousWeb marked its milestone with festive traditions, shared celebrations, and cherished memories that the whole team will remember for many years to come, together with families and friends of the company';
    const line = renderPageList('event', [page(1, { summary })]).reply.split('\n').find((l) => l.startsWith('1.'))!;
    expect(line.endsWith('…')).toBe(true);
    const tail = line.slice(line.indexOf('– ') + 2, -1);
    expect(summary.startsWith(tail)).toBe(true);
    expect(summary.charAt(tail.length)).toBe(' ');
  });
});

describe('page helpers', () => {
  it('formats dates in UTC and rejects nonsense', () => {
    expect(formatDate('2026-11-16T23:30:00Z')).toBe('16 Nov 2026');
    expect(formatDate('not a date')).toBeNull();
  });
  it('takes each page once, in order, and skips pages with no address', () => {
    const c = (id: string, url: string | null) => ({ documentId: id, documentTitle: id, documentUrl: url, documentKind: 'event', documentPublishedAt: null, documentSummary: null }) as never;
    expect(pagesFromChunks([c('a', 'u1'), c('a', 'u1'), c('b', null), c('c', 'u3')]).map((p) => p.documentId)).toEqual(['a', 'c']);
  });
});

describe('looksTruncated', () => {
  it('flags text that stops mid-sentence (the real failure: "An innovative ")', () => {
    expect(looksTruncated('5. **Flame Free Fiesta** (published 30 Jan 2026) – An innovative ')).toBe(true);
    expect(looksTruncated('Retry with exponential backoff and')).toBe(true);
  });
  it('accepts finished text: punctuation, closing quote or bracket, bold, emoji', () => {
    for (const ok of ['Done.', 'Really?', 'See the page (below)', 'It is **final**', "That's 'it'", 'Thanks 🙂', 'Wait…']) expect(looksTruncated(ok), ok).toBe(false);
    expect(looksTruncated('')).toBe(false);
  });
});

describe('trimToLastSentence', () => {
  it('cuts an unfinished last list item and keeps the finished ones', () => {
    const draft = '1. **A** – Done well.\n\n2. **B** – Also done.\n\n3. **C** (published 30 Jan 2026) – An innovative ';
    expect(trimToLastSentence(draft)).toBe('1. **A** – Done well.\n\n2. **B** – Also done.');
  });
  it('does not treat a list number as a sentence end', () => {
    expect(trimToLastSentence('Here are the events: 1. **A** and 2. **B** and')).toBe('');
  });
  it('returns nothing when there is no finished sentence worth keeping, so the original is left to the fact-check', () => {
    expect(trimToLastSentence('Refunds take five days')).toBe('');
    expect(trimToLastSentence('Ok. And then')).toBe('');
  });
});
