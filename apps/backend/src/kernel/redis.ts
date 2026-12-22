import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { CONFIG, type Config } from './config.js';
import { rateLimited } from './errors.js';

@Injectable()
export class RedisService implements OnModuleDestroy {
  readonly client: Redis;

  constructor(@Inject(CONFIG) config: Config) {
    this.client = new Redis(config.REDIS_URL, {
      keyPrefix: `${config.QUEUE_PREFIX}:app:`,
      maxRetriesPerRequest: 2,
    });
    this.client.on('error', () => {});
  }

  /** Fixed-window counter. Throws once more than `limit` calls arrive in the window. */
  async consume(key: string, limit: number, windowSeconds: number): Promise<void> {
    const results = await this.client
      .multi()
      .set(`limit:${key}`, 0, 'EX', windowSeconds, 'NX')
      .incr(`limit:${key}`)
      .exec();
    const count = Number(results?.[1]?.[1]);
    if (!Number.isFinite(count) || count > limit) throw rateLimited();
  }

  async reset(key: string): Promise<void> {
    await this.client.del(`limit:${key}`);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client.status !== 'end') await this.client.quit();
  }
}
