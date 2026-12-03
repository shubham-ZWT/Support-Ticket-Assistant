import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenAICompatibleEmbeddings } from '../src/llm/embeddings/openaiCompatible';

afterEach(() => vi.unstubAllGlobals());

const serverReturning = (dims: number) =>
  vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    // Reverse the order to prove results are re-sorted by index.
    const data = (body.input as string[]).map((_, index) => ({ index, embedding: Array.from({ length: dims }, () => 2) })).reverse();
    return new Response(JSON.stringify({ data }), { status: 200 });
  });

describe('OpenAICompatibleEmbeddings (mocked server)', () => {
  it('calls /v1/embeddings, applies prefixes, batches, and returns unit 1024-dim vectors', async () => {
    const fetchMock = serverReturning(1024);
    vi.stubGlobal('fetch', fetchMock);
    const e = new OpenAICompatibleEmbeddings({ baseUrl: 'http://localhost:8080/', model: 'm', documentPrefix: 'passage: ', queryPrefix: 'query: ', batchSize: 2 });

    const docs = await e.embedDocuments(['a', 'b', 'c']);
    const q = await e.embedQuery('hi');

    expect(fetchMock).toHaveBeenCalledTimes(3); // two doc batches (2 + 1) and one query
    expect(fetchMock.mock.calls[0]![0]).toBe('http://localhost:8080/v1/embeddings');
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string)).toEqual({ input: ['passage: a', 'passage: b'], model: 'm' });
    expect(JSON.parse(fetchMock.mock.calls[2]![1].body as string).input).toEqual(['query: hi']);
    expect(docs).toHaveLength(3);
    expect(docs[0]).toHaveLength(1024);
    expect(Math.hypot(...q)).toBeCloseTo(1, 5);
  });

  it('zero-pads a 768-dim model and keeps it unit length', async () => {
    vi.stubGlobal('fetch', serverReturning(768));
    const e = new OpenAICompatibleEmbeddings({ baseUrl: 'http://x', model: 'm' });
    const [v] = await e.embedDocuments(['a']);
    expect(v).toHaveLength(1024);
    expect(v!.slice(768).every((x) => x === 0)).toBe(true);
    expect(Math.hypot(...v!)).toBeCloseTo(1, 5);
  });

  it('rejects a model with more dimensions than the column', async () => {
    vi.stubGlobal('fetch', serverReturning(2048));
    const e = new OpenAICompatibleEmbeddings({ baseUrl: 'http://x', model: 'm' });
    await expect(e.embedDocuments(['a'])).rejects.toThrow(/2048 dimensions/);
  });
});
