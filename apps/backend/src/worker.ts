import 'reflect-metadata';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { loadConfig } from './kernel/config.js';
import { Database, WORKER_LIMITS } from './kernel/database/database.js';
import { createLogger } from './kernel/logger.js';
import { RedisService } from './kernel/redis.js';
import { Storage } from './kernel/storage.js';
import { assertAiLogin } from './modules/ai/generator.js';
import { ClaudeModel } from './modules/ai/model.js';
import { SmtpMailer } from './modules/notifications/mailer.js';
import { MetaProvider } from './modules/whatsapp/meta.provider.js';
import { abandonOutboxJob, carryOutErasures, cleanup, deliverMessages, handleOutboxJob, type OutboxJob, relayOutbox, sweep } from './worker/jobs.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config);
  const db = new Database(config, WORKER_LIMITS);
  await db.assertSafeLogin();
  // The model reads through a login of its own that can propose and nothing else.
  const aiDb = config.AI_DATABASE_URL ? new Database({ ...config, DATABASE_URL: config.AI_DATABASE_URL, DATABASE_POOL_MAX: 2 }, WORKER_LIMITS) : null;
  if (aiDb) await assertAiLogin(aiDb);
  const redis = new RedisService(config);
  const storage = new Storage(config);
  const deps = {
    config, db, storage, mailer: new SmtpMailer(config), redis, whatsapp: new MetaProvider(config), aiDb,
    model: config.ANTHROPIC_API_KEY ? new ClaudeModel(config, { apiKey: config.ANTHROPIC_API_KEY }) : null,
  };

  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  const options = { connection, prefix: config.QUEUE_PREFIX };
  const queue = new Queue('background', options);
  await queue.upsertJobScheduler('cleanup', { every: 3_600_000 }, { name: 'cleanup' });
  await queue.upsertJobScheduler('erasures', { every: 300_000 }, { name: 'erasures' });
  await queue.upsertJobScheduler('sweep', { every: 60_000 }, { name: 'sweep' });
  await queue.upsertJobScheduler('messages', { every: 5_000 }, {
    name: 'messages', opts: { removeOnComplete: true, removeOnFail: { age: 86_400 } },
  });

  const worker = new Worker(
    'background',
    async (job) => {
      if (job.name === 'outbox') await handleOutboxJob(deps, job.data as OutboxJob);
      else if (job.name === 'cleanup') await cleanup(deps);
      else if (job.name === 'sweep') await sweep(deps);
      else if (job.name === 'erasures') await carryOutErasures(deps);
      else if (job.name === 'messages') await deliverMessages(deps);
      else throw new Error(`unknown job ${job.name}`);
    },
    { ...options, concurrency: 5 },
  );
  worker.on('failed', (job, error) => {
    logger.error({ jobId: job?.id, job: job?.name, error: error.message }, 'job failed');
    if (job?.name === 'outbox' && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      void abandonOutboxJob(deps, job.data as OutboxJob, error).catch((e: unknown) =>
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
    storage.onModuleDestroy();
    await redis.onModuleDestroy();
    await aiDb?.onModuleDestroy();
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
