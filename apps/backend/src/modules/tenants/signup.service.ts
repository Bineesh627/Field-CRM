import { Inject, Injectable } from '@nestjs/common';
import { isValidSlug } from '@core-field/validation';
import { sql } from 'kysely';
import { hashPassword, randomToken, sha256 } from '../../kernel/auth/crypto.js';
import { CONFIG, type Config, webUrl } from '../../kernel/config.js';
import { Database, setTenant } from '../../kernel/database/database.js';
import { AppError } from '../../kernel/errors.js';
import { RedisService } from '../../kernel/redis.js';
import type { RequestMeta } from '../../kernel/request.js';
import { MAILER, type Mailer } from '../notifications/mailer.js';
import { signupMail } from '../notifications/messages.js';
import type { SignupDto } from './dto.js';

const PENDING_TTL_SECONDS = 24 * 3600;

interface PendingSignup {
  slug: string;
  company: string;
  adminName: string;
  email: string;
  passwordHash: string;
  currency: string;
  timezone: string;
}

const slugTaken = () => new AppError(409, 'SLUG_TAKEN', 'That workspace address is not available.');

export function currencyDecimals(currency: string): number {
  const format = new Intl.NumberFormat('en', { style: 'currency', currency });
  return Math.min(format.resolvedOptions().maximumFractionDigits ?? 2, 3);
}

/**
 * Nothing is written to the database until the email is verified (PO-16). The pending
 * request waits in Redis under a hash of its token.
 */
@Injectable()
export class SignupService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(MAILER) private readonly mailer: Mailer,
    private readonly db: Database,
    private readonly redis: RedisService,
  ) {}

  async request(dto: SignupDto, meta: RequestMeta): Promise<void> {
    await this.redis.consume(`signup:ip:${meta.ip}`, 10, 3600);
    const slug = dto.slug.toLowerCase();
    if (!isValidSlug(slug)) throw slugTaken();
    if (await this.db.lookupTenant(slug)) throw slugTaken();
    await this.redis.consume(`signup:email:${sha256(dto.email.toLowerCase())}`, 3, 3600);

    const pending: PendingSignup = {
      slug,
      company: dto.company.trim(),
      adminName: dto.adminName.trim(),
      email: dto.email,
      passwordHash: await hashPassword(dto.password),
      currency: dto.currency,
      timezone: dto.timezone,
    };
    const token = randomToken();
    await this.redis.client.set(
      `signup:${sha256(token)}`,
      JSON.stringify(pending),
      'EX',
      PENDING_TTL_SECONDS,
    );
    await this.mailer.send(signupMail(dto.email, webUrl(this.config), token));
  }

  /** Creates the tenant, its first administrator and the starter template in one transaction. */
  async verify(token: string, meta: RequestMeta): Promise<{ slug: string; loginUrl: string }> {
    await this.redis.consume(`signup-verify:ip:${meta.ip}`, 30, 3600);
    const key = `signup:${sha256(token)}`;
    const stored = await this.redis.client.get(key);
    if (!stored) {
      throw new AppError(400, 'INVALID_TOKEN', 'This link is not valid or has expired.');
    }
    const pending = JSON.parse(stored) as PendingSignup;

    try {
      await this.db.kysely.transaction().execute(async (tx) => {
        const { rows } = await sql<{ id: string }>`
          select signup_tenant(${pending.slug}, ${pending.company}, ${pending.currency},
            ${pending.timezone}, ${pending.adminName}, ${pending.email},
            ${pending.passwordHash}) as id`.execute(tx);
        await setTenant(tx, rows[0]!.id);
        await tx
          .updateTable('tenants')
          .set({ currency_decimals: currencyDecimals(pending.currency) })
          .where('id', '=', rows[0]!.id)
          .execute();
        await sql`select seed_industry_template('ac_hvac')`.execute(tx);
      });
    } catch (error) {
      // The unique slug makes a repeated or concurrent verification a single effect.
      if ((error as { code?: string }).code === '23505') throw slugTaken();
      throw error;
    }
    await this.redis.client.del(key);
    return { slug: pending.slug, loginUrl: `${webUrl(this.config, pending.slug)}/login` };
  }
}
