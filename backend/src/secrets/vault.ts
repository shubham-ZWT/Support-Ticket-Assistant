import { DecryptCommand, GenerateDataKeyCommand, KMSClient } from '@aws-sdk/client-kms';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { env } from '../config/env';

/**
 * Encrypts small secrets (a tenant's own API key) for storage. AES-256-GCM, with the owner's id bound in as
 * authenticated data: a sealed value copied into another tenant's row, or edited in any way, fails to open.
 *
 * Two ways to protect the AES key, chosen by configuration and readable side by side (the envelope says which):
 *   env  the key is SECRETS_ENCRYPTION_KEY (local dev, or anywhere you manage the key yourself)
 *   kms  a fresh data key per secret from AWS KMS; only the KMS-encrypted copy is stored (live)
 *
 * Envelope: `v1.env.<iv>.<tag>.<data>`  or  `v1.kms.<encryptedDataKey>.<iv>.<tag>.<data>`, each part base64url.
 */
const b64 = (b: Buffer) => b.toString('base64url');
const unb64 = (s: string) => Buffer.from(s, 'base64url');

let kms: KMSClient | undefined;
const kmsClient = () => (kms ??= new KMSClient({ region: env.S3_REGION }));

function envKey(): Buffer {
  const raw = env.SECRETS_ENCRYPTION_KEY;
  if (!raw) throw new Error('SECRETS_ENCRYPTION_KEY is not set, so secrets cannot be stored or read.');
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('SECRETS_ENCRYPTION_KEY must be 32 bytes, base64 encoded.');
  return key;
}

function encrypt(key: Buffer, plaintext: string, aad: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), data };
}

function decrypt(key: Buffer, iv: Buffer, tag: Buffer, data: Buffer, aad: string): string {
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

/** `owner` is the tenant the secret belongs to; the same value must be given to open it. */
export async function seal(plaintext: string, owner: string): Promise<string> {
  if (env.SECRETS_KMS_KEY_ID) {
    const out = await kmsClient().send(new GenerateDataKeyCommand({ KeyId: env.SECRETS_KMS_KEY_ID, KeySpec: 'AES_256', EncryptionContext: { owner } }));
    const key = Buffer.from(out.Plaintext!);
    try {
      const { iv, tag, data } = encrypt(key, plaintext, owner);
      return ['v1', 'kms', b64(Buffer.from(out.CiphertextBlob!)), b64(iv), b64(tag), b64(data)].join('.');
    } finally {
      key.fill(0);
    }
  }
  const { iv, tag, data } = encrypt(envKey(), plaintext, owner);
  return ['v1', 'env', b64(iv), b64(tag), b64(data)].join('.');
}

export async function open(envelope: string, owner: string): Promise<string> {
  const [version, mode, ...parts] = envelope.split('.');
  if (version !== 'v1') throw new Error('Unknown secret format.');
  if (mode === 'env' && parts.length === 3) {
    return decrypt(envKey(), unb64(parts[0]!), unb64(parts[1]!), unb64(parts[2]!), owner);
  }
  if (mode === 'kms' && parts.length === 4) {
    const out = await kmsClient().send(new DecryptCommand({ CiphertextBlob: unb64(parts[0]!), EncryptionContext: { owner } }));
    const key = Buffer.from(out.Plaintext!);
    try {
      return decrypt(key, unb64(parts[1]!), unb64(parts[2]!), unb64(parts[3]!), owner);
    } finally {
      key.fill(0);
    }
  }
  throw new Error('Unknown secret format.');
}
