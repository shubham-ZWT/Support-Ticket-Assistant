/**
 * Cheap token estimate (~4 chars/token for English). Good enough for chunk sizing;
 * avoids shipping a tokenizer. Chunk limits are far below any model's input limit.
 */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);
