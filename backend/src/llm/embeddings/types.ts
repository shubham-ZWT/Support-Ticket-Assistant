/** The vector column is vector(1024). All providers must produce exactly this many dimensions. */
export const EMBEDDING_DIMENSIONS = 1024;

export interface EmbeddingProvider {
  /** Recorded on every chunk. Query-time retrieval must use the same model as the stored vectors. */
  readonly model: string;
  readonly dimensions: number;
  /** Embeds KB chunks (providers with asymmetric models use their "document" mode). */
  embedDocuments(texts: string[]): Promise<number[][]>;
  /** Embeds a user query (the "query" mode of asymmetric models). */
  embedQuery(text: string): Promise<number[]>;
}
