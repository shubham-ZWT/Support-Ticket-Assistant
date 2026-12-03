import { logger } from '../../lib/logger';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** POST JSON with retry on 429/5xx/network errors (exponential backoff + jitter, honours Retry-After). */
export async function postJsonWithRetry<T>(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  { retries = 5, timeoutMs = 60_000 } = {},
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return (await res.json()) as T;

      const retryable = res.status === 429 || res.status >= 500;
      const text = await res.text().catch(() => '');
      if (!retryable || attempt >= retries) {
        throw new Error(`Embedding request failed (${res.status}): ${text.slice(0, 300)}`);
      }
      const retryAfter = Number(res.headers.get('retry-after'));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(attempt));
    } catch (e) {
      const transient = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'TypeError');
      if (!transient || attempt >= retries) throw e;
      logger.warn({ attempt, err: (e as Error).message }, 'embedding request failed, retrying');
      await sleep(backoff(attempt));
    }
    attempt++;
  }
}

const backoff = (attempt: number) => Math.min(30_000, 500 * 2 ** attempt) + Math.random() * 250;
