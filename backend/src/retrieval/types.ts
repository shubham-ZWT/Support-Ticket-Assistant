export type SearchMode = 'hybrid' | 'vector' | 'keyword';

/** A chunk as returned by a single search (before fusion). */
export interface Hit {
  id: string;
  documentId: string;
  documentTitle: string;
  documentFilename: string;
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

export interface RetrievalResult {
  query: string;
  mode: SearchMode;
  chunks: RetrievedChunk[];
  coverage: Coverage;
  embeddingModel: string;
  timings: { embedMs: number; searchMs: number; totalMs: number; vectorMs?: number; keywordMs?: number; fuseMs?: number };
}
