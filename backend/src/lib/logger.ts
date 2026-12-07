import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import pino from 'pino';
import { env } from '../config/env';

/** The events that say where time went. They are also written, one readable line each, to TIMING_LOG_FILE. */
const TIMING_EVENTS = new Set([
  'embedding', 'retrieval', 'ingest_start', 'ingest_done', 'ingest_unchanged', 'chat_turn',
  'crawl_discover', 'crawl_run_created', 'crawl_item', 'crawl_embed_batch', 'crawl_run_done',
]);

const timingFile = env.TIMING_LOG_FILE || null;
if (timingFile) {
  try {
    mkdirSync(dirname(timingFile), { recursive: true });
  } catch {
    // The terminal log still works if the folder cannot be created.
  }
}

function writeTimingLine(obj: Record<string, unknown>, msg: string | undefined) {
  if (!timingFile) return;
  const { event, tenantId, ...detail } = obj;
  const ts = new Date().toISOString().replace('T', ' ').replace('Z', '');
  const line = `${ts}  ${String(event).padEnd(16)} ${msg ?? ''}  | ${JSON.stringify({ tenant: typeof tenantId === 'string' ? tenantId.slice(0, 8) : undefined, ...detail })}
`;
  try {
    // Synchronous on purpose: a few short lines per request, and none are lost when the process exits.
    appendFileSync(timingFile, line);
  } catch {
    // never let a full disk or a locked file break a request
  }
}

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: ['req.headers.authorization', 'req.headers["x-api-key"]', 'req.headers.cookie', 'apiKey', '*.apiKey', 'req.body.apiKey'],
  hooks: {
    logMethod(args, method) {
      const [first, second] = args as unknown[];
      if (first && typeof first === 'object' && TIMING_EVENTS.has((first as { event?: string }).event as string)) {
        writeTimingLine(first as Record<string, unknown>, typeof second === 'string' ? second : undefined);
      }
      return method.apply(this, args as Parameters<typeof method>);
    },
  },
  ...(env.NODE_ENV === 'development'
    ? { transport: { target: 'pino-pretty', options: { colorize: true } } }
    : {}),
});
