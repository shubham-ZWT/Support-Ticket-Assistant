import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { randomBytes } from 'node:crypto';
import { env } from '../config/env';
import { badRequest } from '../lib/errors';

/** Logos are shown on customers' sites, so keep them small. */
export const LOGO_MAX_BYTES = 200 * 1024;

/** SVG is deliberately not allowed: an SVG opened directly can run script. */
const TYPES = [
  { mime: 'image/png', ext: 'png', test: (b: Buffer) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/jpeg', ext: 'jpg', test: (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/webp', ext: 'webp', test: (b: Buffer) => b.length > 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
] as const;

let client: S3Client | undefined;
function s3(): S3Client {
  return (client ??= new S3Client({
    region: env.S3_REGION,
    ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    // Without explicit keys the SDK's default chain applies (IAM role, env vars), which is what live AWS usually wants.
    ...(env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY ? { credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY } } : {}),
  }));
}

/** Where a stored logo is read from by browsers. */
export function logoPublicUrl(key: string | null | undefined): string | null {
  return key ? `${env.S3_PUBLIC_URL}/${key}` : null;
}

/** Checks the real file type from its bytes (the filename and the browser's content type are not trusted). */
export function detectLogo(buffer: Buffer, size = buffer.length) {
  if (size > LOGO_MAX_BYTES) throw badRequest(`The logo is too large. Use an image under ${LOGO_MAX_BYTES / 1024} KB.`);
  const type = TYPES.find((t) => t.test(buffer));
  if (!type) throw badRequest('The logo must be a PNG, JPG or WebP image.');
  return type;
}

/** Stores the logo and returns its key. The key is unique per upload, so it can be cached forever and old copies never show. */
export async function putLogo(tenantId: string, buffer: Buffer): Promise<string> {
  const type = detectLogo(buffer);
  const key = `logos/${tenantId}/${randomBytes(6).toString('hex')}.${type.ext}`;
  await s3().send(
    new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: key, Body: buffer, ContentType: type.mime, CacheControl: 'public, max-age=31536000, immutable' }),
  );
  return key;
}

export async function deleteLogo(key: string): Promise<void> {
  await s3().send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: key }));
}
