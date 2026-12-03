import { logger } from '../../lib/logger';
import { postJsonWithRetry } from './http';
import { EMBEDDING_DIMENSIONS, type EmbeddingProvider } from './types';

interface Response { data: { index: number; embedding: number[] }[] }

export interface OpenAICompatibleOptions {
  /** Server root, e.g. http://localhost:8080 (Hugging Face TEI, Ollama, vLLM, ...). `/v1/embeddings` is appended. */
  baseUrl: string;
  /** Sent as `model` and recorded on every chunk. */
  model: string;
  apiKey?: string;
  /** Prepended to chunks / questions for models that need it (e5: "passage: " / "query: ", nomic: "search_document: " / "search_query: "). */
  documentPrefix?: string;
  queryPrefix?: string;
  batchSize?: number;
  /** Per-request timeout. CPU inference of a full batch can take a while. */
  timeoutMs?: number;
}

/**
 * Any server that speaks the OpenAI `/v1/embeddings` protocol: self-hosted open models via Hugging Face
 * Text Embeddings Inference, Ollama, vLLM. No per-token cost and no provider rate limits; the limit is the
 * server's own CPU/GPU.
 *
 * The vector column is vector(1024):
 * - a model with exactly 1024 dims (bge-m3, Qwen3-Embedding-0.6B, arctic-embed-l-v2) is used as is;
 * - a smaller model (768 dims) is zero-padded, which leaves cosine similarity unchanged;
 * - a larger one is rejected (truncating is only valid for Matryoshka models, so that is an explicit choice).
 */
export class OpenAICompatibleEmbeddings implements EmbeddingProvider {
  readonly dimensions = EMBEDDING_DIMENSIONS;
  readonly model: string;
  private readonly url: string;
  private readonly headers: Record<string, string>;
  private readonly docPrefix: string;
  private readonly queryPrefix: string;
  private readonly batch: number;
  private readonly timeoutMs: number;
  private warnedPad = false;

  constructor(opts: OpenAICompatibleOptions) {
    this.model = opts.model;
    this.url = `${opts.baseUrl.replace(/\/+$/, '')}/v1/embeddings`;
    this.headers = opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {};
    this.docPrefix = opts.documentPrefix ?? '';
    this.queryPrefix = opts.queryPrefix ?? '';
    this.batch = opts.batchSize ?? 32;
    this.timeoutMs = opts.timeoutMs ?? 120_000;
  }

  private async embed(texts: string[], prefix: string): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += this.batch) {
      const batch = texts.slice(i, i + this.batch).map((t) => prefix + t);
      const res = await postJsonWithRetry<Response>(
        this.url,
        this.headers,
        { input: batch, model: this.model },
        { timeoutMs: this.timeoutMs },
      );
      if (res.data?.length !== batch.length) throw new Error('Embedding server returned an unexpected number of vectors');
      out.push(...[...res.data].sort((a, b) => a.index - b.index).map((d) => this.fit(d.embedding)));
    }
    return out;
  }

  /** Fits a vector to the column size and makes it unit length (cosine search assumes it). */
  private fit(v: number[]): number[] {
    if (v.length > this.dimensions) {
      throw new Error(`Model "${this.model}" returns ${v.length} dimensions; the column holds ${this.dimensions}. Use a ${this.dimensions}-dim model.`);
    }
    if (v.length < this.dimensions && !this.warnedPad) {
      this.warnedPad = true;
      logger.warn({ model: this.model, dims: v.length }, 'embedding model has fewer dimensions than the column; zero-padding (cosine unaffected)');
    }
    const norm = Math.hypot(...v) || 1;
    const out = new Array<number>(this.dimensions).fill(0);
    for (let i = 0; i < v.length; i++) out[i] = (v[i] as number) / norm;
    return out;
  }

  embedDocuments(texts: string[]) { return this.embed(texts, this.docPrefix); }
  async embedQuery(text: string) { return (await this.embed([text], this.queryPrefix))[0] as number[]; }
}
