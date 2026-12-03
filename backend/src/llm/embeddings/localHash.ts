import { createHash } from 'node:crypto';
import { EMBEDDING_DIMENSIONS, type EmbeddingProvider } from './types';

const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'is', 'it', 'for', 'on', 'with', 'as', 'at', 'by', 'be', 'this', 'that']);

/**
 * Offline, deterministic feature-hashing embedder (signed unigrams + bigrams, L2-normalised).
 * It captures LEXICAL overlap only, with no semantics or synonyms. It exists so the whole pipeline
 * runs and is testable without an API key. Never use it for real retrieval quality.
 */
export class LocalHashEmbeddings implements EmbeddingProvider {
  readonly model = 'local-hash-v1';
  readonly dimensions = EMBEDDING_DIMENSIONS;

  private vectorize(text: string): number[] {
    const v = new Array<number>(this.dimensions).fill(0);
    const words = (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !STOP.has(w));
    const feats = [...words, ...words.slice(1).map((w, i) => `${words[i]}_${w}`)];
    for (const f of feats) {
      const h = createHash('md5').update(f).digest();
      const idx = h.readUInt32LE(0) % this.dimensions;
      v[idx] = (v[idx] as number) + (h[4]! & 1 ? 1 : -1);
    }
    const norm = Math.hypot(...v) || 1;
    return v.map((x) => x / norm);
  }

  async embedDocuments(texts: string[]) { return texts.map((t) => this.vectorize(t)); }
  async embedQuery(text: string) { return this.vectorize(text); }
}
