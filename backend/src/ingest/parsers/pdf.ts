import { HttpError } from '../../lib/errors';
import { renderTable } from '../mdTable';
import type { ParsedDocument } from '../types';

/* eslint-disable @typescript-eslint/no-explicit-any */
// pdfjs-dist v3 ships a CommonJS build; the "canvas" warning it prints is about rendering, which we never use.
// Loaded lazily: the import is slow and prints a harmless "canvas" warning, so only pay for it on PDFs.
let pdfjsModule: any;
const loadPdfjs = (): any =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (pdfjsModule ??= require('pdfjs-dist/legacy/build/pdf.js'));

const stripExt = (name: string) => name.replace(/\.[^.]+$/, '');

interface Segment { x0: number; x1: number; text: string }
interface Line { y: number; size: number; segments: Segment[]; text: string }
type Block =
  | { kind: 'heading'; size: number; text: string }
  | { kind: 'para'; text: string }
  | { kind: 'table'; rows: string[][] };

const COL_TOLERANCE = 6; // pt: segments starting within this distance share a column

// --------------------------------------------------------------------------
// Page text -> lines of column-segmented text
// --------------------------------------------------------------------------

function buildLines(items: any[]): Line[] {
  const text = items
    .filter((i) => typeof i.str === 'string' && i.str.trim() !== '')
    .map((i) => ({ str: i.str as string, x: i.transform[4] as number, y: i.transform[5] as number, w: i.width as number, size: Math.hypot(i.transform[0], i.transform[1]) || (i.height as number) }));

  text.sort((a, b) => b.y - a.y || a.x - b.x);

  const rows: (typeof text)[] = [];
  for (const it of text) {
    const row = rows[rows.length - 1];
    if (row && Math.abs((row[0] as { y: number }).y - it.y) <= Math.max(2, it.size * 0.4)) row.push(it);
    else rows.push([it]);
  }

  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const segments: Segment[] = [];
    for (const it of row) {
      const last = segments[segments.length - 1];
      // A gap wider than ~1.5em starts a new column segment; smaller gaps are just word spacing.
      if (last && it.x - last.x1 < it.size * 1.5) {
        const gap = it.x - last.x1;
        last.text += (gap > it.size * 0.15 ? ' ' : '') + it.str;
        last.x1 = it.x + it.w;
      } else segments.push({ x0: it.x, x1: it.x + it.w, text: it.str });
    }
    return {
      y: (row[0] as { y: number }).y,
      size: Math.max(...row.map((r) => r.size)),
      segments,
      text: segments.map((s) => s.text).join(' ').replace(/\s+/g, ' ').trim(),
    };
  });
}

// --------------------------------------------------------------------------
// Table detection (heuristic: aligned column segments across consecutive lines)
// --------------------------------------------------------------------------

function clusterColumns(lines: Line[]): number[] {
  const xs = lines.flatMap((l) => l.segments.map((s) => s.x0)).sort((a, b) => a - b);
  const cols: number[] = [];
  for (const x of xs) {
    const last = cols[cols.length - 1];
    if (last === undefined || x - last > COL_TOLERANCE) cols.push(x);
  }
  return cols;
}

const colIndex = (cols: number[], x: number): number => {
  let idx = 0;
  cols.forEach((c, i) => { if (c <= x + COL_TOLERANCE) idx = i; });
  return idx;
};

function toTable(run: Line[]): string[][] | null {
  const cols = clusterColumns(run.filter((l) => l.segments.length >= 2));
  if (cols.length < 2) return null;
  const rows: string[][] = [];
  for (const line of run) {
    if (line.segments.length >= 2) {
      const row = Array<string>(cols.length).fill('');
      for (const s of line.segments) {
        const i = colIndex(cols, s.x0);
        row[i] = row[i] ? `${row[i]} ${s.text}` : s.text;
      }
      rows.push(row);
    } else {
      // single segment inside a table run = wrapped cell text; attach to the previous row
      const prev = rows[rows.length - 1];
      const seg = line.segments[0] as Segment;
      if (prev) {
        const i = colIndex(cols, seg.x0);
        prev[i] = prev[i] ? `${prev[i]} ${seg.text}` : seg.text;
      }
    }
  }
  return rows.length >= 2 ? rows : null;
}

// --------------------------------------------------------------------------
// Page -> blocks
// --------------------------------------------------------------------------

const BULLET = /^([•▪◦●·-]|\d{1,2}[.)])\s+/;

function pageBlocks(lines: Line[], bodySize: number, headingSizes: number[]): { blocks: Block[]; tables: number } {
  const blocks: Block[] = [];
  let tables = 0;
  let para: { text: string; lastY: number; size: number } | null = null;
  const flushPara = () => { if (para) blocks.push({ kind: 'para', text: para.text.trim() }); para = null; };

  for (let i = 0; i < lines.length; ) {
    const line = lines[i] as Line;

    // heading: noticeably larger than body text, short, single segment
    if (line.size >= bodySize * 1.15 && line.segments.length === 1 && line.text.length <= 140) {
      flushPara();
      blocks.push({ kind: 'heading', size: line.size, text: line.text });
      i++;
      continue;
    }

    // table run: consecutive multi-segment lines (plus wrapped single-segment continuations)
    if (line.segments.length >= 2) {
      let j = i;
      const run: Line[] = [];
      while (j < lines.length) {
        const l = lines[j] as Line;
        const gap = j > i ? Math.abs((lines[j - 1] as Line).y - l.y) : 0;
        const isHeading = l.size >= bodySize * 1.15;
        const continuation = l.segments.length === 1 && run.length > 0 && gap < l.size * 2.2 &&
          (l.segments[0] as Segment).x0 > (run[0] as Line).segments[0]!.x0 + COL_TOLERANCE;
        if (!isHeading && (l.segments.length >= 2 || continuation)) { run.push(l); j++; } else break;
      }
      const multi = run.filter((l) => l.segments.length >= 2).length;
      const grid = multi >= 2 ? toTable(run) : null;
      if (grid) {
        flushPara();
        blocks.push({ kind: 'table', rows: grid });
        tables++;
        i = j;
        continue;
      }
    }

    // paragraph / list item assembly
    const startsItem = BULLET.test(line.text);
    const gap = para ? Math.abs(para.lastY - line.y) : 0;
    if (para && !startsItem && gap <= para.size * 1.6) {
      const hyphen = para.text.endsWith('-') && /^[a-z]/.test(line.text);
      para.text = hyphen ? para.text.slice(0, -1) + line.text : `${para.text} ${line.text}`;
      para.lastY = line.y;
    } else {
      flushPara();
      para = { text: startsItem ? line.text.replace(BULLET, '- ') : line.text, lastY: line.y, size: line.size };
    }
    i++;
  }
  flushPara();
  void headingSizes;
  return { blocks, tables };
}

// --------------------------------------------------------------------------
// Public API
// --------------------------------------------------------------------------

const normForRepeat = (t: string) => t.replace(/\d+/g, '#').toLowerCase();
const PAGE_NUMBER = /^\s*(page\s*)?\d+(\s*(\/|of)\s*\d+)?\s*$/i;

export async function parsePdf(buffer: Buffer, filename: string): Promise<ParsedDocument> {
  const warnings: string[] = [];
  let doc: any;
  try {
    doc = await loadPdfjs().getDocument({ data: new Uint8Array(buffer), useSystemFonts: true, disableFontFace: true, verbosity: 0 }).promise;
  } catch (e) {
    const msg = (e as Error).message ?? '';
    if (/password/i.test(msg)) throw new HttpError(422, 'PDF is password protected', 'unsupported_pdf');
    throw new HttpError(422, 'Could not read PDF (corrupt or not a PDF)', 'invalid_pdf');
  }

  const pages: Line[][] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    pages.push(buildLines(content.items));
  }
  const meta = await doc.getMetadata().catch(() => null);
  await doc.destroy();

  const totalChars = pages.reduce((n, ls) => n + ls.reduce((m, l) => m + l.text.length, 0), 0);
  if (totalChars < 30 * Math.max(1, pages.length) && totalChars < 200) {
    throw new HttpError(422, 'PDF has no text layer (looks scanned). OCR is not supported yet.', 'scanned_pdf');
  }

  // Drop running headers/footers: text repeated at the top/bottom of many pages, and bare page numbers.
  if (pages.length >= 3) {
    const counts = new Map<string, number>();
    for (const ls of pages) {
      for (const l of [...ls.slice(0, 2), ...ls.slice(-2)]) {
        const k = normForRepeat(l.text);
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
    }
    const threshold = Math.max(3, Math.ceil(pages.length * 0.5));
    for (let i = 0; i < pages.length; i++) {
      const ls = pages[i] as Line[];
      pages[i] = ls.filter((l, idx) => {
        const edge = idx < 2 || idx >= ls.length - 2;
        return !(edge && ((counts.get(normForRepeat(l.text)) ?? 0) >= threshold || PAGE_NUMBER.test(l.text)));
      });
    }
  }

  // Body size = the font size carrying the most characters.
  const weight = new Map<number, number>();
  for (const l of pages.flat()) {
    const k = Math.round(l.size * 2) / 2;
    weight.set(k, (weight.get(k) ?? 0) + l.text.length);
  }
  const bodySize = [...weight.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;

  const all: Block[] = [];
  let tableCount = 0;
  for (const ls of pages) {
    const { blocks, tables } = pageBlocks(ls, bodySize, []);
    all.push(...blocks);
    tableCount += tables;
  }

  // Heading levels by rank of distinct heading sizes (largest = #).
  const sizes = [...new Set(all.filter((b) => b.kind === 'heading').map((b) => Math.round((b as { size: number }).size * 2) / 2))].sort((a, b) => b - a);

  const md = all
    .map((b) => {
      if (b.kind === 'heading') {
        const level = Math.min(4, sizes.indexOf(Math.round(b.size * 2) / 2) + 1);
        return `${'#'.repeat(level)} ${b.text}`;
      }
      if (b.kind === 'table') return renderTable(b.rows);
      return b.text;
    })
    .join('\n\n');

  if (sizes.length === 0) warnings.push('no headings detected from font sizes; chunks will have no heading path');
  if (tableCount) warnings.push(`${tableCount} table(s) detected by layout heuristics; verify the output on table-heavy PDFs`);
  warnings.push('multi-column page layouts are read as a single column');

  const metaTitle = (meta?.info as { Title?: string } | undefined)?.Title?.trim();
  const title = md.match(/^#\s+(.+)$/m)?.[1]?.trim() || metaTitle || stripExt(filename);
  return { title, markdown: md.trim(), warnings };
}
