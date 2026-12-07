export type SearchMode = 'hybrid' | 'vector' | 'keyword';

/** A chunk as returned by a single search (before fusion). */
export interface Hit {
  id: string;
  documentId: string;
  documentTitle: string;
  documentFilename: string;
  /** Website pages only: where the page lives, what kind it is, and its short description. */
  documentUrl?: string | null;
  documentKind?: string | null;
  documentSummary?: string | null;
  /** ISO date the page was published, when the site says. */
  documentPublishedAt?: string | null;
  headingPath: string;
  text: string;
  tokenCount: number;
  /** Cosine similarity to the query (1 = identical). Null only in keyword-only mode. */
  similarity: number | null;
}

export interface RetrievedChunk extends Hit {
  /** 1-based rank in each list, or null if the search did not return the chunk. */
  vectorRank: number | null;
  keywordRank: number | null;
  /** Reciprocal-rank-fusion score. Relative only; never use it for the coverage gate. */
  fusedScore: number;
}

export interface Coverage {
  /** Highest cosine similarity among the returned chunks. Null in keyword-only mode. */
  topSimilarity: number | null;
  threshold: number;
  /** False means "the KB does not cover this": do not generate, escalate and log a KB gap. */
  covered: boolean;
}

/** One page (document) that matched, with its best chunk similarity. Used to suggest pages to read. */
export interface RelatedPage {
  documentId: string;
  title: string;
  url: string;
  kind: string | null;
  summary: string | null;
  /** Highest cosine similarity among this page's matching chunks. */
  similarity: number;
}

export interface RetrievalResult {
  query: string;
  mode: SearchMode;
  chunks: RetrievedChunk[];
  /** Set when the question asked for the latest item of a kind and the pages were chosen by publish date, not similarity. */
  recency?: { kind: string; pages: { title: string; publishedAt: string }[]; /** How many pages the customer asked for, when they gave a number. */ requested?: number; /** The customer wants several items listed, not one described. */ list?: boolean } | null;
  /** Matching pages that have a web address, best first, from ALL fused candidates (not just the chunks sent to the model). */
  related: RelatedPage[];
  coverage: Coverage;
  embeddingModel: string;
  timings: { embedMs: number; searchMs: number; totalMs: number; vectorMs?: number; keywordMs?: number; fuseMs?: number };
}
