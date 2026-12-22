import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';
import { CONFIG, type Config } from '../config.js';
import type { Schema } from './schema.js';

export type Tx = Transaction<Schema>;

// A date column is a calendar day. Parsing it into a Date would shift it by the server's zone.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

@Injectable()
export class Database implements OnModuleDestroy {
  readonly kysely: Kysely<Schema>;
  private closed = false;

  constructor(@Inject(CONFIG) config: Config) {
    const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: config.DATABASE_POOL_MAX });
    // An idle client can be dropped by the server; the pool replaces it.
    pool.on('error', () => {});
    this.kysely = new Kysely<Schema>({ dialect: new PostgresDialect({ pool }) });
  }

  /**
   * The only way to reach tenant data. The setting is local to the transaction, so it cannot
   * survive on a pooled connection.
   */
  withTenant<T>(tenantId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.kysely.transaction().execute(async (tx) => {
      await setTenant(tx, tenantId);
      return work(tx);
    });
  }

  /**
   * For the customer portal. Besides the tenant, row-level security then shows only this
   * customer's records. Both IDs come from the session row, never from the request.
   */
  withCustomer<T>(tenantId: string, customerId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.withTenant(tenantId, async (tx) => {
      await setCustomer(tx, customerId);
      return work(tx);
    });
  }

  async lookupTenant(slug: string): Promise<string | null> {
    const { rows } = await sql<{ id: string | null }>`select lookup_tenant(${slug}) as id`.execute(
      this.kysely,
    );
    return rows[0]?.id ?? null;
  }

  /** The company whose confirmed WhatsApp number this is. */
  async lookupChannel(numberId: string): Promise<string | null> {
    const { rows } = await sql<{ id: string | null }>`select lookup_channel(${numberId}) as id`.execute(this.kysely);
    return rows[0]?.id ?? null;
  }

  /** Refuses to run with a login that could get around row-level security. */
  async assertSafeLogin(): Promise<void> {
    const { rows } = await sql<{ unsafe: boolean; owns: boolean }>`
      select (rolsuper or rolbypassrls) as unsafe,
             exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                     where n.nspname = 'public' and pg_has_role(c.relowner, 'MEMBER')) as owns
      from pg_roles where rolname = current_user`.execute(this.kysely);
    if (!rows[0] || rows[0].unsafe || rows[0].owns) {
      throw new Error(
        'Refusing to start: the database login is a superuser, can bypass row-level security or owns tables.',
      );
    }
  }

  async ping(): Promise<void> {
    await sql`select 1`.execute(this.kysely);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.kysely.destroy();
  }
}

export async function setTenant(tx: Tx, tenantId: string): Promise<void> {
  await sql`select set_config('app.tenant_id', ${tenantId}, true)`.execute(tx);
}

async function setCustomer(tx: Tx, customerId: string): Promise<void> {
  if (!customerId) throw new Error('a portal transaction needs a customer');
  await sql`select set_config('app.customer_id', ${customerId}, true)`.execute(tx);
}
