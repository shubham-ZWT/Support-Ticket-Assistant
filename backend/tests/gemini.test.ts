import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiEmbeddings } from '../src/llm/embeddings/gemini';

afterEach(() => vi.unstubAllGlobals());

describe('GeminiEmbeddings (mocked API)', () => {
  it('sends task types, requests 1024 dims, authenticates by header, and normalises vectors', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      return new Response(
        JSON.stringify({ embeddings: body.requests.map(() => ({ values: Array.from({ length: 1024 }, () => 3) })) }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const g = new GeminiEmbeddings('test-key');
    const [doc] = await g.embedDocuments(['hello']);
    const q = await g.embedQuery('hi');

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toContain('gemini-embedding-001:batchEmbedContents');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-key');
    const req = JSON.parse(init.body as string).requests[0];
    expect(req).toMatchObject({ taskType: 'RETRIEVAL_DOCUMENT', outputDimensionality: 1024 });
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body as string).requests[0].taskType).toBe('RETRIEVAL_QUERY');

    expect(doc).toHaveLength(1024);
    expect(Math.hypot(...doc!)).toBeCloseTo(1, 5); // unit length
    expect(Math.hypot(...q)).toBeCloseTo(1, 5);
  });

  it('batches in groups of 100 and retries on 429', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (_u: string, init: RequestInit) => {
      calls++;
      if (calls === 1) return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } });
      const n = JSON.parse(init.body as string).requests.length;
      return new Response(JSON.stringify({ embeddings: Array.from({ length: n }, () => ({ values: [1, 0, 0] })) }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const out = await new GeminiEmbeddings('k').embedDocuments(Array.from({ length: 150 }, (_, i) => `t${i}`));
    expect(out).toHaveLength(150);
    expect(fetchMock).toHaveBeenCalledTimes(3); // 1 retried + 2 batches (100 + 50)
  });
});
