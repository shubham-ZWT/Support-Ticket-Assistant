import type { ParsedDocument } from '../types';

const stripExt = (name: string) => name.replace(/\.[^.]+$/, '');

export function parseMarkdown(buffer: Buffer, filename: string): ParsedDocument {
  let md = buffer.toString('utf8').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const warnings: string[] = [];
  let title: string | undefined;

  // YAML front matter: use `title:` if present, never index the metadata itself.
  const fm = md.match(/^---\n([\s\S]*?)\n---\n?/);
  if (fm) {
    const t = fm[1]?.match(/^title:\s*["']?(.+?)["']?\s*$/m);
    if (t) title = t[1];
    md = md.slice(fm[0].length);
  }

  title ??= md.match(/^#\s+(.+?)\s*#*\s*$/m)?.[1]?.trim();
  title ??= stripExt(filename);

  return { title, markdown: md.trim(), warnings };
}
