import { describe, expect, it } from 'vitest';
import { chunkMarkdown } from '../src/ingest/chunker';
import { estimateTokens } from '../src/ingest/tokens';

const para = (n: number, seed = 'Sentence') =>
  Array.from({ length: n }, (_, i) => `${seed} number ${i} explains one distinct point about the refund process.`).join(' ');

describe('chunkMarkdown', () => {
  it('builds heading paths and keeps sections apart', () => {
    const md = `# Guide\n\n## Refunds\n\n### Eligibility\n\n${para(12, 'Elig')}\n\n### Timing\n\n${para(12, 'Time')}`;
    const chunks = chunkMarkdown(md, 'Guide');
    expect(chunks.map((c) => c.headingPath)).toEqual(['Guide > Refunds > Eligibility', 'Guide > Refunds > Timing']);
    expect(chunks[0]!.contextText.startsWith('Guide > Refunds > Eligibility\n')).toBe(true); // title not duplicated
    expect(chunks.map((c) => c.ordinal)).toEqual([0, 1]);
  });

  it('prefixes the doc title when the content has no matching H1', () => {
    const chunks = chunkMarkdown(`## Setup\n\n${para(10)}`, 'Okta Guide');
    expect(chunks[0]!.contextText.startsWith('Okta Guide > Setup\n')).toBe(true);
  });

  it('keeps a small table whole and linearises rows for embedding', () => {
    const md = `# Plans\n\n| Plan | Price | Limit |\n| --- | --- | --- |\n| Pro | $20 | 1000 |\n| Team | $50 | 5000 |`;
    const [c] = chunkMarkdown(md, 'Plans');
    expect(c!.metadata.hasTable).toBe(true);
    expect(c!.text).toContain('| Pro | $20 | 1000 |'); // shown as a table
    expect(c!.contextText).toContain('Plan: Pro; Price: $20; Limit: 1000'); // embedded as header-paired facts
  });

  it('splits a large table by rows and repeats the header in every piece', () => {
    const rows = Array.from({ length: 120 }, (_, i) => `| Item ${i} | Description of item number ${i} with some extra words | ${i * 10} |`);
    const md = `# Catalog\n\n| Name | Description | Cost |\n| --- | --- | --- |\n${rows.join('\n')}`;
    const chunks = chunkMarkdown(md, 'Catalog', { targetTokens: 200, maxTokens: 300 });
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) {
      expect(c.text.startsWith('| Name | Description | Cost |\n| --- | --- | --- |')).toBe(true);
      expect(estimateTokens(c.text)).toBeLessThanOrEqual(300);
    }
    // no row lost or duplicated
    const all = chunks.flatMap((c) => c.text.split('\n').filter((l) => l.startsWith('| Item')));
    expect(all).toHaveLength(120);
    expect(new Set(all).size).toBe(120);
  });

  it('never cuts a small code block', () => {
    const code = '```bash\nnpm install\nnpm run build\n```';
    const md = `# Install\n\n${para(25)}\n\n${code}\n\n${para(25, 'After')}`;
    const chunks = chunkMarkdown(md, 'Install', { targetTokens: 150, maxTokens: 250 });
    const withCode = chunks.filter((c) => c.text.includes('npm install'));
    expect(withCode).toHaveLength(1);
    expect(withCode[0]!.text).toContain(code);
  });

  it('overlaps prose when a section is split, and not across sections', () => {
    const md = `# A\n\n## One\n\n${para(60, 'Alpha')}\n\n## Two\n\n${para(60, 'Beta')}`;
    const chunks = chunkMarkdown(md, 'A', { targetTokens: 150, maxTokens: 250, overlapTokens: 40 });
    const one = chunks.filter((c) => c.headingPath.endsWith('One'));
    expect(one.length).toBeGreaterThan(1);
    // second chunk starts with the tail of the first
    const overlap = one[1]!.text.split('\n\n')[0]!;
    expect(one[0]!.text.endsWith(overlap)).toBe(true);
    expect(estimateTokens(overlap)).toBeLessThanOrEqual(40);
    // the first chunk of section Two carries nothing from section One
    const firstTwo = chunks.find((c) => c.headingPath.endsWith('Two'))!;
    expect(firstTwo.text).not.toContain('Alpha');
  });

  it('merges a tiny section into a related previous chunk with its heading inline', () => {
    const md = `# FAQ\n\n## Refunds\n\n${para(15)}\n\n### Digital goods\n\nYes, within 30 days.`;
    const chunks = chunkMarkdown(md, 'FAQ');
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.text).toContain('### Digital goods');
    expect(chunks[0]!.text).toContain('Yes, within 30 days.');
  });

  it('does not merge tiny sibling sections (that would file a topic under another heading)', () => {
    const md = `# Help

## Password reset

Check your spam folder.

## Rate limits

The API allows 100 requests per minute.`;
    const chunks = chunkMarkdown(md, 'Help');
    expect(chunks.map((c) => c.headingPath)).toEqual(['Help > Password reset', 'Help > Rate limits']);
  });

  it('does not exceed the hard token limit for ordinary prose', () => {
    const md = `# Long\n\n${para(300)}`;
    const chunks = chunkMarkdown(md, 'Long', { targetTokens: 300, maxTokens: 450, overlapTokens: 40 });
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) expect(c.tokenCount).toBeLessThanOrEqual(450 + 40);
  });

  it('handles content before the first heading and empty input', () => {
    expect(chunkMarkdown(`${para(10)}`, 'Doc')[0]!.headingPath).toBe('');
    expect(chunkMarkdown('', 'Doc')).toEqual([]);
    expect(chunkMarkdown('# Only a heading', 'Doc')).toEqual([]);
  });

  it('unescapes markdown escapes in heading paths', () => {
    const [c] = chunkMarkdown(`## 1\\. Overview\n\n${para(10)}`, 'Doc');
    expect(c!.headingPath).toBe('1. Overview');
  });
});
