import mammoth from 'mammoth';
import TurndownService from 'turndown';
import { renderTable } from '../mdTable';
import type { ParsedDocument } from '../types';

const stripExt = (name: string) => name.replace(/\.[^.]+$/, '');

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

const cellToText = (html: string) =>
  decode(
    html
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/(p|li)>/gi, ' ')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Parses an HTML table into a rectangular grid, honouring colspan/rowspan by repeating the cell text
 * across the spanned area (so every row keeps its row-label and column header after flattening).
 */
function htmlTableToGrid(tableHtml: string): string[][] {
  const grid: string[][] = [];
  const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch: RegExpExecArray | null;
  let r = 0;
  while ((rowMatch = rowRe.exec(tableHtml))) {
    grid[r] ??= [];
    const row = grid[r] as string[];
    const cellRe = /<t[dh]([^>]*)>([\s\S]*?)<\/t[dh]>/gi;
    let cellMatch: RegExpExecArray | null;
    let c = 0;
    while ((cellMatch = cellRe.exec(rowMatch[1] as string))) {
      while (row[c] !== undefined) c++; // skip slots already filled by a rowspan above
      const attrs = cellMatch[1] ?? '';
      const colspan = Math.max(1, parseInt(attrs.match(/colspan="?(\d+)/i)?.[1] ?? '1', 10));
      const rowspan = Math.max(1, parseInt(attrs.match(/rowspan="?(\d+)/i)?.[1] ?? '1', 10));
      const text = cellToText(cellMatch[2] as string);
      for (let dr = 0; dr < rowspan; dr++) {
        grid[r + dr] ??= [];
        for (let dc = 0; dc < colspan; dc++) (grid[r + dr] as string[])[c + dc] = text;
      }
      c += colspan;
    }
    r++;
  }
  // Fill holes left by sparse rows.
  return grid.map((row) => Array.from(row, (v) => v ?? ''));
}

export async function parseDocx(buffer: Buffer, filename: string): Promise<ParsedDocument> {
  const warnings: string[] = [];
  const result = await mammoth.convertToHtml(
    { buffer },
    {
      styleMap: ["p[style-name='Title'] => h1:fresh", "p[style-name='Subtitle'] => h2:fresh"],
      // Images are not indexed; avoid inlining megabytes of base64.
      convertImage: mammoth.images.imgElement(() => Promise.resolve({ src: '' })),
    },
  );
  for (const m of result.messages) if (m.type === 'warning') warnings.push(`docx: ${m.message}`);

  // Pull tables out first: we render them ourselves so spans and ragged rows are handled.
  const tables: string[] = [];
  let html = result.value.replace(/<table[\s\S]*?<\/table>/gi, (t) => {
    const md = renderTable(htmlTableToGrid(t));
    tables.push(md);
    return md ? `<p>STATBLOCKTABLE${tables.length - 1}END</p>` : '';
  });

  const imageCount = (html.match(/<img\b/gi) ?? []).length;
  if (imageCount) warnings.push(`${imageCount} image(s) ignored (text only)`);

  const td = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced', emDelimiter: '*' });
  td.addRule('dropImages', { filter: 'img', replacement: () => '' });
  let markdown = td.turndown(html);
  markdown = markdown.replace(/STATBLOCKTABLE(\d+)END/g, (_, i: string) => `\n\n${tables[Number(i)] ?? ''}\n\n`);
  markdown = markdown.replace(/\n{3,}/g, '\n\n').trim();

  if (tables.length) warnings.push(`${tables.length} table(s) converted`);
  if (!/^#{1,6}\s/m.test(markdown)) {
    warnings.push('no heading styles found; chunks will have no heading path (use Heading 1-6 styles in Word)');
  }

  const title = markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? stripExt(filename);
  return { title, markdown, warnings };
}
