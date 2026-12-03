/** Shared helpers for turning extracted table grids into GFM Markdown. */

const cleanCell = (c: string): string =>
  c
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/\s{2,}/g, ' ')
    .trim();

/**
 * Renders a grid as a GFM table. The first row is the header. Ragged rows are padded so the
 * table is always rectangular, since a misaligned table silently pairs values with wrong headers.
 */
export function renderTable(rows: string[][]): string {
  const nonEmpty = rows.filter((r) => r.some((c) => c.trim() !== ''));
  if (nonEmpty.length === 0) return '';
  const width = Math.max(...nonEmpty.map((r) => r.length));
  const pad = (r: string[]) => Array.from({ length: width }, (_, i) => cleanCell(r[i] ?? ''));
  const [header, ...body] = nonEmpty.map(pad) as [string[], ...string[][]];
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
  return [line(header), line(header.map(() => '---')), ...body.map(line)].join('\n');
}
