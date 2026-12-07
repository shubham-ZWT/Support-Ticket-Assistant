import { startCrawlWorker } from './crawl/worker';
import { prisma } from './db/prisma';
import { logger } from './lib/logger';

/**
 * Background worker: crawls the websites tenants have selected and builds their knowledge base.
 * Run it next to the API (`npm run worker`). It can be stopped and restarted at any time; the queue lives in the database.
 */
const worker = startCrawlWorker();

async function shutdown(signal: string) {
  logger.info(`${signal} received, stopping the crawl worker`);
  await worker.stop();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
