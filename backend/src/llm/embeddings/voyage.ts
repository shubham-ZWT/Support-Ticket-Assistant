import { postJsonWithRetry } from './http';
import { EMBEDDING_DIMENSIONS, type EmbeddingProvider } from './types';

interface VoyageResponse { data: { index: number; embedding: number[] }[] }

/**
 * Voyage AI (Anthropic's recommended embeddings partner). `voyage-3.5` supports Matryoshka output
 * dimensions, so we request exactly 1024 to match the vector column. Asymmetric: documents and
 * queries are embedded with different `input_type`s, which measurably improves retrieval.
 */
export class VoyageEmbeddings implements EmbeddingProvider {
  readonly dimensions = EMBEDDING_DIMENSIONS;
  private static readonly BATCH = 64;

  constructor(private readonly apiKey: string, readonly model = 'voyage-3.5') {}

  private async embed(texts: string[], inputType: 'document' | 'query'): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += VoyageEmbeddings.BATCH) {
      const batch = texts.slice(i, i + VoyageEmbeddings.BATCH);
      const res = await postJsonWithRetry<VoyageResponse>('https://api.voyageai.com/v1/embeddings', { authorization: `Bearer ${this.apiKey}` }, {
        input: batch,
        model: this.model,
        input_type: inputType,
        output_dimension: this.dimensions,
        truncation: true,
      });
      out.push(...[...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding));
    }
    return out;
  }

  embedDocuments(texts: string[]) { return this.embed(texts, 'document'); }
  async embedQuery(text: string) { return (await this.embed([text], 'query'))[0] as number[]; }
}
