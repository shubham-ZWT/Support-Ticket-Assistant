import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** Constant-time string comparison (hashes first so lengths always match). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
}

export type ApiKeyKind = 'publishable' | 'secret';

/**
 * Generates a tenant API key. `pk_` keys are safe to put in page source (browser-only, origin-locked);
 * `sk_` keys must stay on a server. The plaintext of a secret key is shown once; only its hash is stored.
 */
export function generateApiKey(kind: ApiKeyKind = 'secret'): { plaintext: string; prefix: string; hash: string } {
  const plaintext = `${kind === 'publishable' ? 'pk' : 'sk'}_live_${randomBytes(24).toString('base64url')}`;
  return { plaintext, prefix: plaintext.slice(0, 12), hash: sha256(plaintext) };
}
