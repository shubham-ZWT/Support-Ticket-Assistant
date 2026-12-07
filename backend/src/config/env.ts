import 'dotenv/config';
import { z } from 'zod';

// Empty values in .env (KEY=) should behave as unset.
const optionalString = z.string().optional().transform((v) => (v ? v : undefined));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Plain-text file with one line per embedding, retrieval, ingestion and chat turn (where the time went). Empty disables it. */
  TIMING_LOG_FILE: z.string().default(process.env.NODE_ENV === 'test' ? '' : 'logs/timings.log'),
  DATABASE_URL: z.string().min(1),
  // 'local' is a deterministic offline stand-in for dev/tests only (lexical, not semantic).
  EMBEDDING_PROVIDER: z.enum(['voyage', 'openai', 'gemini', 'openai-compatible', 'local']).default('local'),
  EMBEDDING_MODEL: optionalString,
  // openai-compatible only: a self-hosted server (Hugging Face TEI, Ollama, vLLM) speaking /v1/embeddings.
  EMBEDDING_BASE_URL: optionalString,
  EMBEDDING_API_KEY: optionalString,
  EMBEDDING_DOCUMENT_PREFIX: optionalString,
  EMBEDDING_QUERY_PREFIX: optionalString,
  EMBEDDING_BATCH_SIZE: z.coerce.number().int().min(1).max(256).default(32),
  VOYAGE_API_KEY: optionalString,
  OPENAI_API_KEY: optionalString,
  GEMINI_API_KEY: optionalString,
  ANTHROPIC_API_KEY: optionalString,
  // Cheap model for the guardrail steps (input classifier, grounding judge); stronger one writes the answer.
  CLASSIFIER_MODEL: z.string().default('claude-haiku-5-5'),
  GENERATION_MODEL: z.string().default('claude-sonnet-4-6'),
  GENERATION_EFFORT: z.enum(['low', 'medium', 'high']).default('medium'),
  /** Second-pass LLM check that every claim in the answer is supported by the cited text. */
  GROUNDING_CHECK: z.enum(['on', 'off']).default('on'),
  /** Public URL of this API as customers' browsers reach it. Used in the install snippet. */
  PUBLIC_BASE_URL: z.string().url().default('http://localhost:4000').transform((v) => v.replace(/\/+$/, '')),
  /**
   * Outgoing mail for hand-off notifications. Defaults suit Gmail: use an app password (needs 2-Step Verification),
   * not the account password. Without SMTP_USER/SMTP_PASS the notifications are recorded as failed, never lost.
   */
  SMTP_HOST: z.string().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,
  /** Display name and address on notification emails, e.g. `Support Assistant <you@gmail.com>`. Gmail rewrites the address to SMTP_USER. */
  MAIL_FROM: optionalString,
  /**
   * After a hand-off the client's email is held this long, waiting for the visitor's own address so that one email
   * carries it. When the address arrives the email goes out at once; if it never does, it is sent anyway after this
   * many minutes (marked "no email left"). 0 sends immediately.
   */
  CONTACT_WAIT_MINUTES: z.coerce.number().int().min(0).max(1440).default(10),
  /** Escalated conversations with no activity for this many days are closed automatically. */
  ESCALATION_AUTOCLOSE_DAYS: z.coerce.number().int().min(1).max(365).default(7),
  /** Minimum minutes between "visitor sent another message" emails for one conversation. */
  FOLLOWUP_EMAIL_MINUTES: z.coerce.number().int().min(1).max(1440).default(10),
  /**
   * How many reverse proxies (load balancer, CDN) sit in front of this API, so the public widget API sees the real
   * visitor IP from X-Forwarded-For. Leave 0 when the API is reached directly: otherwise a caller could forge the header.
   * This does NOT cover the admin panel: see PANEL_PROXY_SECRET.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  /**
   * Shared secret between the admin panel's server and this API (set the same value in both). Only a request that
   * proves it with `x-panel-secret` is believed when it says which visitor IP it is acting for (`x-client-ip`), so
   * rate limits and the audit log see the person, not the panel server. Without it the header is ignored.
   */
  PANEL_PROXY_SECRET: z.string().min(16, 'PANEL_PROXY_SECRET must be at least 16 characters').optional().or(z.literal('').transform(() => undefined)),
  /**
   * Request limits (per minute unless stated). Tests default to a huge number so one test file never trips another;
   * the rate-limit tests set the values they need.
   */
  RATE_LIMIT_V1_IP_PER_MIN: z.coerce.number().int().min(1).default(process.env.NODE_ENV === 'test' ? 100_000 : 120),
  /** Every /admin request, per IP, checked before the session is even looked up (so token-guessing floods are cheap to refuse). */
  RATE_LIMIT_ADMIN_IP_PER_MIN: z.coerce.number().int().min(1).default(process.env.NODE_ENV === 'test' ? 100_000 : 1200),
  /** Every /admin request, per signed-in user (all of their devices and addresses together). */
  RATE_LIMIT_ADMIN_USER_PER_MIN: z.coerce.number().int().min(1).default(process.env.NODE_ENV === 'test' ? 100_000 : 300),
  /** Playground chat, knowledge-base search and uploads: each one costs model or embedding calls. Per signed-in user. */
  RATE_LIMIT_HEAVY_PER_MIN: z.coerce.number().int().min(1).default(process.env.NODE_ENV === 'test' ? 100_000 : 30),
  /** Sign-in, accept-invite, forgot/reset password: attempts per IP per 10 minutes. */
  RATE_LIMIT_AUTH_PER_10MIN: z.coerce.number().int().min(1).default(process.env.NODE_ENV === 'test' ? 100_000 : 20),
  /** Where the admin panel is reached by people. Invitation and password-reset links point here. */
  PANEL_URL: z.string().url().default('http://localhost:3000').transform((v) => v.replace(/\/+$/, '')),
  /** A signed-in session ends after this many hours without use, or after SESSION_MAX_DAYS regardless. */
  SESSION_IDLE_HOURS: z.coerce.number().min(0.1).max(720).default(8),
  SESSION_MAX_DAYS: z.coerce.number().min(0.1).max(90).default(7),
  /** Wrong passwords in a row before the account is locked for LOGIN_LOCK_MINUTES. */
  LOGIN_MAX_FAILURES: z.coerce.number().int().min(3).max(50).default(5),
  LOGIN_LOCK_MINUTES: z.coerce.number().min(1).max(1440).default(15),
  /**
   * Object storage for uploaded widget logos (any S3-compatible service). Locally this is MinIO from docker-compose.
   * For AWS S3 leave S3_ENDPOINT empty, set S3_REGION, S3_BUCKET and real keys, and point S3_PUBLIC_URL at the
   * bucket's (or CloudFront's) public address. Only objects under `logos/` need to be publicly readable.
   */
  S3_ENDPOINT: optionalString,
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('support-assistant'),
  S3_ACCESS_KEY_ID: optionalString,
  S3_SECRET_ACCESS_KEY: optionalString,
  /** MinIO needs path-style (host/bucket/key); AWS S3 does not. */
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  /** Public base URL objects are read from, no trailing slash. Logo URL = S3_PUBLIC_URL/<key>. */
  S3_PUBLIC_URL: z.string().url().default('http://localhost:9000/support-assistant').transform((v) => v.replace(/\/+$/, '')),
  /**
   * Encrypts secrets we store for tenants (their own Anthropic API keys). 32 random bytes, base64:
   *   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   * Losing it makes stored keys unreadable (tenants would re-enter them), so keep it in a secret manager.
   * For live, set SECRETS_KMS_KEY_ID instead (an AWS KMS key id or ARN): new secrets are then sealed with a KMS data key.
   * Secrets sealed with the env key stay readable while it is still set, so you can switch without a migration.
   */
  SECRETS_ENCRYPTION_KEY: optionalString,
  SECRETS_KMS_KEY_ID: optionalString,
  /** Invitation links stay valid this long. Password-reset links always last one hour. */
  INVITE_TTL_HOURS: z.coerce.number().min(1).max(720).default(72),

  // ---- Website crawler (sitemap knowledge sources) ----
  /** Sent on every request; sites use it to recognise (and allow-list) the crawler. robots.txt is matched on its first token. */
  CRAWL_USER_AGENT: z.string().default('SupportAssistantBot/1.0 (+knowledge-base crawler)'),
  /** Politeness: requests per second to ONE host. */
  CRAWL_REQUESTS_PER_SECOND: z.coerce.number().min(0.1).max(20).default(1),
  /** Pages fetched at the same time (across hosts; each host is still limited by the rate above). */
  CRAWL_FETCH_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(3),
  /** Pages above this size are skipped. */
  CRAWL_MAX_PAGE_BYTES: z.coerce.number().int().min(10_000).default(5 * 1024 * 1024),
  /** A run may not hold more URLs than this. */
  CRAWL_MAX_URLS_PER_RUN: z.coerce.number().int().min(1).default(10_000),
  /** Pages with fewer words than this are skipped as "thin" (empty shells, video-only pages, listings). */
  CRAWL_MIN_WORDS: z.coerce.number().int().min(0).default(120),
  /** DEV ONLY: allow private/loopback addresses (to crawl a site on your own machine). Never enable on a server. */
  CRAWL_ALLOW_PRIVATE_HOSTS: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
