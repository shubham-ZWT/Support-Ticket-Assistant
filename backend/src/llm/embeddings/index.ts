import { env } from '../../config/env';
import { logger } from '../../lib/logger';
import { GeminiEmbeddings } from './gemini';
import { LocalHashEmbeddings } from './localHash';
import { OpenAIEmbeddings } from './openai';
import { OpenAICompatibleEmbeddings } from './openaiCompatible';
import type { EmbeddingProvider } from './types';
import { VoyageEmbeddings } from './voyage';

export { EMBEDDING_DIMENSIONS } from './types';
export type { EmbeddingProvider } from './types';

let cached: EmbeddingProvider | undefined;

/** Logs every embedding call: how many texts, how long, and the rate. Questions log at debug (retrieval logs them too). */
function withTimingLogs(inner: EmbeddingProvider): EmbeddingProvider {
  const run = async (kind: 'documents' | 'query', texts: string[], call: () => Promise<number[][]>) => {
    const t = Date.now();
    const chars = texts.reduce((n, s) => n + s.length, 0);
    try {
      const out = await call();
      const ms = Date.now() - t;
      logger[kind === 'documents' ? 'info' : 'debug'](
        { event: 'embedding', kind, model: inner.model, texts: texts.length, chars, approxTokens: Math.ceil(chars / 4), ms, textsPerSec: Number((texts.length / Math.max(ms / 1000, 0.001)).toFixed(2)) },
        `embedded ${texts.length} ${kind === 'documents' ? 'chunk(s)' : 'question'} in ${ms}ms with ${inner.model}`,
      );
      return out;
    } catch (err) {
      logger.error({ event: 'embedding', kind, model: inner.model, texts: texts.length, ms: Date.now() - t, err: (err as Error).message }, 'embedding call failed');
      throw err;
    }
  };
  return {
    model: inner.model,
    dimensions: inner.dimensions,
    embedDocuments: (texts) => run('documents', texts, () => inner.embedDocuments(texts)),
    embedQuery: async (text) => (await run('query', [text], async () => [await inner.embedQuery(text)]))[0] as number[],
  };
}

export function getEmbeddingProvider(): EmbeddingProvider {
  if (cached) return cached;
  switch (env.EMBEDDING_PROVIDER) {
    case 'voyage':
      if (!env.VOYAGE_API_KEY) throw new Error('EMBEDDING_PROVIDER=voyage requires VOYAGE_API_KEY');
      cached = new VoyageEmbeddings(env.VOYAGE_API_KEY, env.EMBEDDING_MODEL);
      break;
    case 'openai':
      if (!env.OPENAI_API_KEY) throw new Error('EMBEDDING_PROVIDER=openai requires OPENAI_API_KEY');
      cached = new OpenAIEmbeddings(env.OPENAI_API_KEY, env.EMBEDDING_MODEL);
      break;
    case 'gemini':
      if (!env.GEMINI_API_KEY) throw new Error('EMBEDDING_PROVIDER=gemini requires GEMINI_API_KEY');
      cached = new GeminiEmbeddings(env.GEMINI_API_KEY, env.EMBEDDING_MODEL);
      break;
    case 'openai-compatible':
      if (!env.EMBEDDING_BASE_URL || !env.EMBEDDING_MODEL) {
        throw new Error('EMBEDDING_PROVIDER=openai-compatible requires EMBEDDING_BASE_URL and EMBEDDING_MODEL');
      }
      cached = new OpenAICompatibleEmbeddings({
        baseUrl: env.EMBEDDING_BASE_URL,
        model: env.EMBEDDING_MODEL,
        apiKey: env.EMBEDDING_API_KEY,
        documentPrefix: env.EMBEDDING_DOCUMENT_PREFIX,
        queryPrefix: env.EMBEDDING_QUERY_PREFIX,
        batchSize: env.EMBEDDING_BATCH_SIZE,
      });
      break;
    default:
      logger.warn('Using the offline "local" embedder: lexical only, not suitable for real retrieval quality');
      cached = new LocalHashEmbeddings();
  }
  cached = withTimingLogs(cached);
  return cached;
}
