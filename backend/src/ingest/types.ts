export interface ParsedDocument {
  title: string;
  /** Normalised Markdown: the single intermediate format every parser produces. */
  markdown: string;
  warnings: string[];
}

export interface Chunk {
  ordinal: number;
  /** "Refunds > Eligibility". Empty when the content precedes any heading. */
  headingPath: string;
  /** What the model is shown (and what we cite). */
  text: string;
  /** What is embedded and keyword-indexed: title + heading path + searchable text. */
  contextText: string;
  tokenCount: number;
  metadata: { hasTable: boolean; hasCode: boolean; split: boolean };
}

export interface ChunkOptions {
  /** Soft size limit per chunk, in (estimated) tokens. */
  targetTokens: number;
  /** Hard limit; a chunk only exceeds `target` to absorb a tiny tail or merge a tiny section. */
  maxTokens: number;
  /** Sections smaller than this are merged into a related neighbour. */
  minTokens: number;
  /** Tail of the previous chunk repeated at the start of the next, only when prose is split mid-section. */
  overlapTokens: number;
}

export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = {
  targetTokens: 400,
  maxTokens: 700,
  minTokens: 80,
  overlapTokens: 60,
};

/** Bump when parsing/chunking behaviour changes so unchanged files get re-ingested. */
export const CHUNKER_VERSION = 1;
