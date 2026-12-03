import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chunkMarkdown } from '../src/ingest/chunker';
import { detectKind, parseDocument } from '../src/ingest/parsers';
import { makePdf, type PdfText } from './helpers/makePdf';

describe('detectKind', () => {
  it('rejects files whose bytes do not match their extension', () => {
    expect(() => detectKind('a.pdf', Buffer.from('hello'))).toThrow(/not a valid PDF/);
    expect(() => detectKind('a.docx', Buffer.from('hello'))).toThrow(/not a valid .docx/);
    expect(() => detectKind('a.exe', Buffer.from('MZ'))).toThrow(/unsupported/);
  });
});

describe('markdown parser', () => {
  it('uses front matter title and strips the metadata', async () => {
    const doc = await parseDocument('x.md', Buffer.from('---\ntitle: "Refund Policy"\ntags: [a]\n---\n\n## Eligibility\n\nText.'));
    expect(doc.title).toBe('Refund Policy');
    expect(doc.markdown).not.toContain('tags');
  });
  it('falls back to the first H1, then the filename', async () => {
    expect((await parseDocument('x.md', Buffer.from('# Hello\n\nbody'))).title).toBe('Hello');
    expect((await parseDocument('my-guide.md', Buffer.from('just text'))).title).toBe('my-guide');
  });
});

describe('docx parser', () => {
  it('keeps headings and converts tables to markdown tables', async () => {
    const doc = await parseDocument('poc.docx', readFileSync(join(__dirname, 'fixtures/poc.docx')));
    expect(doc.title).toBe('Support Ticket Assistant: Proof of Concept');
    expect(doc.markdown).toContain('| Component | POC choice | Production path |');
    expect(doc.markdown).toContain('| Ticket | Expected result |');
    expect(doc.warnings).toContain('2 table(s) converted');

    const chunks = chunkMarkdown(doc.markdown, doc.title);
    const tableChunk = chunks.find((c) => c.headingPath.includes('Technical Approach'))!;
    expect(tableChunk.metadata.hasTable).toBe(true);
    expect(tableChunk.contextText).toContain('Component: Retrieval; POC choice: BM25, in memory');
    expect(chunks.some((c) => c.headingPath.endsWith('1. Overview'))).toBe(true);
  });
});

describe('pdf parser', () => {
  const body = (y: number, text: string): PdfText => ({ x: 72, y, size: 11, text });
  const footer = (n: number): PdfText[] => [
    { x: 72, y: 30, size: 9, text: 'Acme Corp Confidential' },
    { x: 300, y: 18, size: 9, text: `Page ${n}` },
  ];

  const pdf = makePdf([
    [
      { x: 72, y: 740, size: 22, text: 'Refund Policy' },
      { x: 72, y: 700, size: 16, text: 'Eligibility' },
      body(678, 'Customers may request a refund within thirty days of the original purchase date,'),
      body(664, 'provided the product has not been used and the receipt is available for inspection.'),
      body(640, 'Digital goods follow the same rules, but licence keys must not be redeemed yet.'),
      { x: 72, y: 600, size: 16, text: 'Refund windows by plan' },
      { x: 72, y: 578, size: 11, text: 'Plan' }, { x: 220, y: 578, size: 11, text: 'Price' }, { x: 340, y: 578, size: 11, text: 'Refund window' },
      { x: 72, y: 562, size: 11, text: 'Starter' }, { x: 220, y: 562, size: 11, text: '$10' }, { x: 340, y: 562, size: 11, text: '14 days' },
      { x: 72, y: 546, size: 11, text: 'Pro' }, { x: 220, y: 546, size: 11, text: '$20' }, { x: 340, y: 546, size: 11, text: '30 days' },
      ...footer(1),
    ],
    [
      body(700, 'Refunds are issued to the original payment method within five to ten business days.'),
      body(686, 'Bank processing times can add further delay that we cannot control or speed up.'),
      ...footer(2),
    ],
    [
      body(700, 'Contact support if you have not received your refund after fifteen business days.'),
      ...footer(3),
    ],
  ]);

  it('detects headings by font size, rebuilds the table, and drops headers/footers', async () => {
    const doc = await parseDocument('policy.pdf', pdf);
    expect(doc.title).toBe('Refund Policy');
    expect(doc.markdown).toMatch(/^# Refund Policy/m);
    expect(doc.markdown).toMatch(/^## Eligibility/m);
    expect(doc.markdown).toContain('| Plan | Price | Refund window |');
    expect(doc.markdown).toContain('| Starter | $10 | 14 days |');
    expect(doc.markdown).toContain('| Pro | $20 | 30 days |');
    expect(doc.markdown).not.toContain('Acme Corp Confidential');
    expect(doc.markdown).not.toMatch(/^Page \d/m);
    // wrapped lines are joined into one paragraph
    expect(doc.markdown).toContain('original purchase date, provided the product');
  });

  it('chunks the PDF with working heading paths and a table chunk', async () => {
    const doc = await parseDocument('policy.pdf', pdf);
    const chunks = chunkMarkdown(doc.markdown, doc.title);
    expect(chunks.some((c) => c.metadata.hasTable && c.contextText.includes('Plan: Pro; Price: $20; Refund window: 30 days'))).toBe(true);
  });

  it('rejects a PDF with no text layer (scanned) with a clear error', async () => {
    const empty = makePdf([[]]);
    await expect(parseDocument('scan.pdf', empty)).rejects.toThrow(/no text layer/);
  });
});
