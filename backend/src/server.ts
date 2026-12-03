import { createApp } from './api/app';
import { purgeExpiredAuthRows } from './auth/session.service';
import { env } from './config/env';
import { prisma } from './db/prisma';
import { logger } from './lib/logger';
import { startNotifyWorker, stopNotifyWorker } from './notify/outbox';

const app = createApp();
const server = app.listen(env.PORT, () => logger.info(`API listening on :${env.PORT}`));
startNotifyWorker();

// Housekeeping for sessions and one-time tokens that can never be valid again.
const purgeTimer = setInterval(() => void purgeExpiredAuthRows().catch((err) => logger.warn({ err }, 'auth purge failed')), 60 * 60_000);
purgeTimer.unref();

async function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down`);
  stopNotifyWorker();
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
