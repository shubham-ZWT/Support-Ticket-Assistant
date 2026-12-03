import { Lexer, type Token, type Tokens } from 'marked';
import { estimateTokens } from './tokens';
import { DEFAULT_CHUNK_OPTIONS, type Chunk, type ChunkOptions } from './types';

/**
 * Structure-aware Markdown chunker.
 *
 * 1. Split into sections by heading; each section knows its heading path.
 * 2. Pack a section's blocks into chunks of ~targetTokens. Blocks are atomic where possible:
 *    code blocks and tables are never cut mid-structure; oversized ones are split on safe
 *    boundaries (table rows with the header repeated, code on line boundaries).
 * 3. Overlap: when prose in a section is split across chunks, the tail of the previous chunk is
 *    repeated at the start of the next. Not applied to tables/code, which carry their own context.
 * 4. Tiny sections are merged into a related neighbour so we don't index "Yes, within 30 days."
 *    as its own chunk without context.
 */

interface Unit {
  kind: 'prose' | 'code' | 'table';
  /** Shown to the model. */
  text: string;
  /** Embedded/indexed. Differs from `text` for tables (row linearisation). */
  embed: string;
}

interface Section {
  path: string[];
  level: number;
  units: Unit[];
}

interface Draft {
  path: string[];
  level: number;
  units: Unit[];
  text: string;
  embed: string;
  overlap: string;
  split: boolean;
}

const tok = estimateTokens;

/** Markdown escapes (e.g. Word's "1. Overview" -> "1\. Overview") are noise in a heading path. */
const unescapeMd = (s: string) => s.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1');

// --------------------------------------------------------------------------
// Splitting oversized blocks
// --------------------------------------------------------------------------

const SENTENCE_BOUNDARY = /(?<=[.!?])\s+(?=[A-Z0-9"'(\[])/;

function splitSentences(text: string): string[] {
  return text.split(SENTENCE_BOUNDARY).filter((s) => s.length > 0);
}

/** Splits prose to pieces <= limit tokens, on sentence boundaries, then words as a last resort. */
function splitProse(text: string, limit: number): string[] {
  if (tok(text) <= limit) return [text];
  const pieces: string[] = [];
  let cur = '';
  const flush = () => {
    if (cur) pieces.push(cur);
    cur = '';
  };
  for (const sentence of splitSentences(text)) {
    if (tok(sentence) > limit) {
      flush();
      let buf = '';
      for (const word of sentence.split(/\s+/)) {
        if (tok(`${buf} ${word}`) > limit && buf) {
          pieces.push(buf);
          buf = word;
        } else buf = buf ? `${buf} ${word}` : word;
      }
      cur = buf;
      continue;
    }
    if (cur && tok(`${cur} ${sentence}`) > limit) flush();
    cur = cur ? `${cur} ${sentence}` : sentence;
  }
  flush();
  return pieces;
}

function codeUnits(raw: string, limit: number): Unit[] {
  const text = raw.replace(/\n+$/, '');
  if (tok(text) <= limit) return [{ kind: 'code', text, embed: text }];
  const lines = text.split('\n');
  const open = lines[0]?.startsWith('```') || lines[0]?.startsWith('~~~') ? lines[0] : '```';
  const inner = open === lines[0] ? lines.slice(1, lines[lines.length - 1]?.startsWith('```') ? -1 : undefined) : lines;
  const out: Unit[] = [];
  let cur: string[] = [];
  const flush = () => {
    if (!cur.length) return;
    const t = `${open}\n${cur.join('\n')}\n\`\`\``;
    out.push({ kind: 'code', text: t, embed: t });
    cur = [];
  };
  for (const line of inner) {
    if (cur.length && tok(`${cur.join('\n')}\n${line}`) > limit) flush();
    cur.push(line);
  }
  flush();
  return out;
}

const cellText = (c: Tokens.TableCell): string => c.text.replace(/\s+/g, ' ').trim();

/** "Plan: Pro; Price: $20; Limit: 1000". Pairs values with their headers, which embeds far better than pipes. */
function linearizeRow(headers: string[], cells: string[]): string {
  return cells
    .map((c, i) => (c ? `${headers[i] || `Column ${i + 1}`}: ${c}` : ''))
    .filter(Boolean)
    .join('; ');
}

/**
 * Tables stay whole when they fit. Otherwise they are split by rows and the header row is repeated
 * in every piece, so a retrieved fragment is still readable and self-describing.
 */
function tableUnits(t: Tokens.Table, limit: number): Unit[] {
  const rawLines = t.raw.trim().split('\n');
  const headLines = rawLines.slice(0, 2).join('\n');
  const rowLines = rawLines.slice(2);
  const headers = t.header.map(cellText);
  const rows = t.rows.map((r) => r.map(cellText));

  const make = (from: number, to: number): Unit => {
    const text = `${headLines}\n${rowLines.slice(from, to).join('\n')}`;
    const embed = rows
      .slice(from, to)
      .map((r) => linearizeRow(headers, r))
      .join('\n');
    return { kind: 'table', text, embed: `${headers.join(' | ')}\n${embed}` };
  };

  if (tok(t.raw) <= limit) return [make(0, rowLines.length)];

  const out: Unit[] = [];
  let start = 0;
  const headCost = tok(headLines);
  let used = headCost;
  for (let i = 0; i < rowLines.length; i++) {
    const cost = tok(rowLines[i] ?? '');
    if (i > start && used + cost > limit) {
      out.push(make(start, i));
      start = i;
      used = headCost;
    }
    used += cost;
  }
  out.push(make(start, rowLines.length));
  return out;
}

function listUnits(raw: string, items: string[], limit: number): Unit[] {
  if (tok(raw) <= limit) return [{ kind: 'prose', text: raw.trim(), embed: raw.trim() }];
  const out: Unit[] = [];
  let cur: string[] = [];
  const flush = () => {
    if (!cur.length) return;
    const t = cur.join('\n');
    out.push({ kind: 'prose', text: t, embed: t });
    cur = [];
  };
  for (const item of items) {
    const text = item.trimEnd();
    if (tok(text) > limit) {
      flush();
      for (const p of splitProse(text, limit)) out.push({ kind: 'prose', text: p, embed: p });
      continue;
    }
    if (cur.length && tok(`${cur.join('\n')}\n${text}`) > limit) flush();
    cur.push(text);
  }
  flush();
  return out;
}

function tokenToUnits(token: Token, limit: number): Unit[] {
  switch (token.type) {
    case 'paragraph':
    case 'text':
    case 'blockquote':
    case 'html': {
      const raw = (token as Tokens.Generic).raw.trim();
      return raw ? splitProse(raw, limit).map((p) => ({ kind: 'prose', text: p, embed: p })) : [];
    }
    case 'list': {
      const l = token as Tokens.List;
      return listUnits(l.raw, l.items.map((i) => i.raw), limit);
    }
    case 'code':
      return codeUnits((token as Tokens.Code).raw, limit);
    case 'table':
      return tableUnits(token as Tokens.Table, limit);
    default:
      return []; // space, hr, def, ...
  }
}

// --------------------------------------------------------------------------
// Packing
// --------------------------------------------------------------------------

function overlapTail(text: string, overlapTokens: number): string {
  if (overlapTokens <= 0) return '';
  const sentences = splitSentences(text);
  let tail = '';
  for (let i = sentences.length - 1; i >= 0; i--) {
    const candidate = tail ? `${sentences[i]} ${tail}` : (sentences[i] as string);
    if (tok(candidate) > overlapTokens) break;
    tail = candidate;
  }
  return tail;
}

function packSection(section: Section, o: ChunkOptions): Draft[] {
  const groups: Unit[][] = [];
  let cur: Unit[] = [];
  const size = (us: Unit[]) => tok(us.map((u) => u.text).join('\n\n'));

  for (const unit of section.units) {
    const next = [...cur, unit];
    const fits = size(next) <= o.targetTokens;
    // Absorb a unit that overshoots only slightly when the current chunk is still small.
    const absorb = cur.length > 0 && size(cur) < o.minTokens && size(next) <= o.maxTokens;
    if (cur.length === 0 || fits || absorb) cur = next;
    else {
      groups.push(cur);
      cur = [unit];
    }
  }
  if (cur.length) groups.push(cur);

  // A tiny trailing group is folded into the previous one rather than left as an orphan.
  if (groups.length > 1) {
    const last = groups[groups.length - 1] as Unit[];
    const prev = groups[groups.length - 2] as Unit[];
    if (size(last) < o.minTokens && size([...prev, ...last]) <= o.maxTokens) {
      groups.splice(groups.length - 2, 2, [...prev, ...last]);
    }
  }

  const split = groups.length > 1;
  return groups.map((units, i) => {
    const prevUnits = groups[i - 1];
    const lastPrev = prevUnits?.[prevUnits.length - 1];
    const overlap =
      i > 0 && lastPrev?.kind === 'prose' && units[0]?.kind === 'prose'
        ? overlapTail(lastPrev.text, o.overlapTokens)
        : '';
    return {
      path: section.path,
      level: section.level,
      units,
      text: units.map((u) => u.text).join('\n\n'),
      embed: units.map((u) => u.embed).join('\n\n'),
      overlap,
      split,
    };
  });
}

/** A tiny subsection may fold into its ancestor's chunk. Siblings never merge: that would file one topic under another's heading. */
const isAncestorOrSame = (ancestor: string[], path: string[]) =>
  ancestor.length <= path.length && ancestor.every((seg, i) => seg === path[i]);

// --------------------------------------------------------------------------
// Public API
// --------------------------------------------------------------------------

export function chunkMarkdown(
  markdown: string,
  docTitle: string,
  options: Partial<ChunkOptions> = {},
): Chunk[] {
  const o: ChunkOptions = { ...DEFAULT_CHUNK_OPTIONS, ...options };
  const tokens = Lexer.lex(markdown);

  // 1. sections
  const sections: Section[] = [];
  const stack: { level: number; text: string }[] = [];
  let current: Section = { path: [], level: 0, units: [] };
  sections.push(current);
  for (const token of tokens) {
    if (token.type === 'heading') {
      const h = token as Tokens.Heading;
      while (stack.length && (stack[stack.length - 1] as { level: number }).level >= h.depth) stack.pop();
      stack.push({ level: h.depth, text: unescapeMd(h.text.trim()) });
      current = { path: stack.map((s) => s.text), level: h.depth, units: [] };
      sections.push(current);
    } else {
      current.units.push(...tokenToUnits(token, o.targetTokens));
    }
  }

  // 2. pack
  const drafts: Draft[] = [];
  for (const section of sections) {
    if (section.units.length === 0) continue;
    const packed = packSection(section, o);

    // 3. fold a tiny single-chunk subsection into its parent's chunk
    const only = packed.length === 1 ? (packed[0] as Draft) : undefined;
    const prev = drafts[drafts.length - 1];
    if (only && prev && tok(only.text) < o.minTokens && isAncestorOrSame(prev.path, only.path)) {
      const heading = only.path.length ? `${'#'.repeat(Math.min(only.level, 6))} ${only.path[only.path.length - 1]}\n` : '';
      if (tok(prev.text) + tok(only.text) + tok(heading) <= o.maxTokens) {
        prev.text += `\n\n${heading}${only.text}`;
        prev.embed += `\n\n${heading}${only.embed}`;
        prev.units.push(...only.units);
        continue;
      }
    }
    drafts.push(...packed);
  }

  // 4. finalise
  return drafts.map((d, ordinal) => {
    const headingPath = d.path.join(' > ');
    const text = d.overlap ? `${d.overlap}\n\n${d.text}` : d.text;
    const embedBody = d.overlap ? `${d.overlap}\n\n${d.embed}` : d.embed;
    const prefix = [d.path[0] === docTitle ? '' : docTitle, headingPath].filter(Boolean).join(' > ');
    return {
      ordinal,
      headingPath,
      text,
      contextText: prefix ? `${prefix}\n${embedBody}` : embedBody,
      tokenCount: tok(text),
      metadata: {
        hasTable: d.units.some((u) => u.kind === 'table'),
        hasCode: d.units.some((u) => u.kind === 'code'),
        split: d.split,
      },
    };
  });
}
