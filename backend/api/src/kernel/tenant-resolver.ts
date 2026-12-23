import { Inject, Injectable } from '@nestjs/common';
import { SLUG_PATTERN } from '@core-field/validation';
import { CONFIG, type Config } from './config.js';
import { Database } from './database/database.js';
import { RedisService } from './redis.js';
import type { AppRequest, ResolvedTenant } from './request.js';

/** The tenant label of `<slug>.<base domain>`, or null for any other host. */
export function slugFromHost(host: string | undefined, baseDomain: string): string | null {
  const name = host?.toLowerCase().replace(/:\d+$/, '');
  if (!name?.endsWith(`.${baseDomain}`)) return null;
  const label = name.slice(0, -(baseDomain.length + 1));
  return SLUG_PATTERN.test(label) ? label : null;
}

@Injectable()
export class TenantResolver {
  private readonly cache = new Map<string, { id: string; until: number }>();

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: Database,
    private readonly redis: RedisService,
  ) {}

  /** Reads only the Host header, never a body or query. Behind a frontend hosted elsewhere, see frontend-proxy.ts. */
  async resolve(request: AppRequest): Promise<ResolvedTenant | null> {
    const slug = slugFromHost(request.headers.host, this.config.BASE_DOMAIN);
    if (!slug) return null;
    const cached = this.cache.get(slug);
    if (cached && cached.until > Date.now()) return { id: cached.id, slug };

    const id = await this.db.lookupTenant(slug);
    if (!id) {
      await this.redis.consume(`lookup:${request.ip}`, 30, 60);
      return null;
    }
    this.cache.set(slug, { id, until: Date.now() + 60_000 });
    return { id, slug };
  }
}
