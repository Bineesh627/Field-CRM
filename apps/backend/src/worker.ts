import 'reflect-metadata';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { loadConfig } from './kernel/config.js';
import { Database } from './kernel/database/database.js';
import { createLogger } from './kernel/logger.js';
import { SmtpMailer } from './modules/notifications/mailer.js';
import { abandonOutboxJob, cleanup, handleOutboxJob, type OutboxJob, relayOutbox, sweep } from './worker/jobs.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config);
  const db = new Database(config);
  await db.assertSafeLogin();
  const deps = { config, db, mailer: new SmtpMailer(config) };

  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  const options = { connection, prefix: config.QUEUE_PREFIX };
  const queue = new Queue('background', options);
  await queue.upsertJobScheduler('cleanup', { every: 3_600_000 }, { name: 'cleanup' });
  await queue.upsertJobScheduler('sweep', { every: 60_000 }, { name: 'sweep' });

  const worker = new Worker(
    'background',
    async (job) => {
      if (job.name === 'outbox') await handleOutboxJob(deps, job.data as OutboxJob);
      else if (job.name === 'cleanup') await cleanup(deps);
      else if (job.name === 'sweep') await sweep(deps);
      else throw new Error(`unknown job ${job.name}`);
    },
    { ...options, concurrency: 5 },
  );
  worker.on('failed', (job, error) => {
    logger.error({ jobId: job?.id, job: job?.name, error: error.message }, 'job failed');
    if (job?.name === 'outbox' && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      void abandonOutboxJob(deps, job.data as OutboxJob).catch((e: unknown) =>
        logger.error({ jobId: job.id, error: (e as Error).message }, 'could not abandon job'),
      );
    }
  });

  let relaying: Promise<unknown> | null = null;
  const timer = setInterval(() => {
    relaying ??= relayOutbox(db, queue)
      .catch((error: unknown) => logger.error({ error: (error as Error).message }, 'relay failed'))
      .finally(() => (relaying = null));
  }, config.OUTBOX_POLL_MS);

  const stop = async () => {
    clearInterval(timer);
    await relaying;
    await worker.close();
    await queue.close();
    await connection.quit();
    await db.onModuleDestroy();
    process.exit(0);
  };
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
  logger.info('worker running');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
