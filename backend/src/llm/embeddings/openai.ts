import { postJsonWithRetry } from './http';
import { EMBEDDING_DIMENSIONS, type EmbeddingProvider } from './types';

interface OpenAIResponse { data: { index: number; embedding: number[] }[] }

/** OpenAI text-embedding-3 models accept a `dimensions` parameter, so 3-large fits the 1024-dim column. */
export class OpenAIEmbeddings implements EmbeddingProvider {
  readonly dimensions = EMBEDDING_DIMENSIONS;
  private static readonly BATCH = 96;

  constructor(private readonly apiKey: string, readonly model = 'text-embedding-3-large') {}

  private async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += OpenAIEmbeddings.BATCH) {
      const res = await postJsonWithRetry<OpenAIResponse>('https://api.openai.com/v1/embeddings', { authorization: `Bearer ${this.apiKey}` }, {
        input: texts.slice(i, i + OpenAIEmbeddings.BATCH),
        model: this.model,
        dimensions: this.dimensions,
      });
      out.push(...[...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding));
    }
    return out;
  }

  embedDocuments(texts: string[]) { return this.embed(texts); }
  async embedQuery(text: string) { return (await this.embed([text]))[0] as number[]; }
}
