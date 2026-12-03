import { postJsonWithRetry } from './http';
import { EMBEDDING_DIMENSIONS, type EmbeddingProvider } from './types';

interface GeminiBatchResponse { embeddings: { values: number[] }[] }

/**
 * Google Gemini embeddings (`gemini-embedding-001`), usable on the free tier with a Google AI Studio key.
 *
 * - Native output is 3072-dim; the model is Matryoshka-trained so it can be truncated. We request 1024
 *   to match the vector column.
 * - Truncated vectors are NOT unit-length, so we L2-normalise them (cosine search needs it).
 * - Asymmetric task types: RETRIEVAL_DOCUMENT for chunks, RETRIEVAL_QUERY for user questions.
 */
export class GeminiEmbeddings implements EmbeddingProvider {
  readonly dimensions = EMBEDDING_DIMENSIONS;
  private static readonly BATCH = 100; // API limit per batchEmbedContents call

  constructor(private readonly apiKey: string, readonly model = 'gemini-embedding-001') {}

  private async embed(texts: string[], taskType: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY'): Promise<number[][]> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:batchEmbedContents`;
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += GeminiEmbeddings.BATCH) {
      const batch = texts.slice(i, i + GeminiEmbeddings.BATCH);
      const res = await postJsonWithRetry<GeminiBatchResponse>(
        url,
        { 'x-goog-api-key': this.apiKey },
        {
          requests: batch.map((text) => ({
            model: `models/${this.model}`,
            content: { parts: [{ text }] },
            taskType,
            outputDimensionality: this.dimensions,
          })),
        },
        // Free tier has tight per-minute quotas; allow more patient retries.
        { retries: 8 },
      );
      if (res.embeddings?.length !== batch.length) throw new Error('Gemini returned an unexpected number of embeddings');
      out.push(...res.embeddings.map((e) => normalize(e.values)));
    }
    return out;
  }

  embedDocuments(texts: string[]) { return this.embed(texts, 'RETRIEVAL_DOCUMENT'); }
  async embedQuery(text: string) { return (await this.embed([text], 'RETRIEVAL_QUERY'))[0] as number[]; }
}

function normalize(v: number[]): number[] {
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}
