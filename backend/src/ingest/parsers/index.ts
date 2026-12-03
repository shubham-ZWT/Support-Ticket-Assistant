import { badRequest } from '../../lib/errors';
import type { ParsedDocument } from '../types';
import { parseDocx } from './docx';
import { parseMarkdown } from './markdown';
import { parsePdf } from './pdf';

export const SUPPORTED_EXTENSIONS = ['.md', '.markdown', '.docx', '.pdf'] as const;

const ext = (name: string) => name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? '';

/** Extension says what the user intended; magic bytes confirm the file really is that type. */
export function detectKind(filename: string, buffer: Buffer): 'md' | 'docx' | 'pdf' {
  const e = ext(filename);
  if (e === '.pdf') {
    if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') throw badRequest(`${filename}: not a valid PDF`);
    return 'pdf';
  }
  if (e === '.docx') {
    if (buffer.subarray(0, 2).toString('latin1') !== 'PK') throw badRequest(`${filename}: not a valid .docx`);
    return 'docx';
  }
  if (e === '.md' || e === '.markdown') {
    if (buffer.includes(0)) throw badRequest(`${filename}: binary content in a Markdown file`);
    return 'md';
  }
  throw badRequest(`${filename}: unsupported type "${e || 'none'}". Supported: ${SUPPORTED_EXTENSIONS.join(', ')}`);
}

export async function parseDocument(filename: string, buffer: Buffer): Promise<ParsedDocument> {
  switch (detectKind(filename, buffer)) {
    case 'md': return parseMarkdown(buffer, filename);
    case 'docx': return parseDocx(buffer, filename);
    case 'pdf': return parsePdf(buffer, filename);
  }
}
