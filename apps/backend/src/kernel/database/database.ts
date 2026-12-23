import { Inject, Injectable, type OnModuleDestroy, Optional } from '@nestjs/common';
import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';
import { CONFIG, type Config } from '../config.js';
import { busy } from '../errors.js';
import { Turns } from '../turns.js';
import type { Schema } from './schema.js';

export type Tx = Transaction<Schema>;

// A date column is a calendar day. Parsing it into a Date would shift it by the server's zone.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

export interface DatabaseLimits {
  /** One statement. */
  statementMs: number;
  /** Waiting for a row or another lock that somebody else holds. */
  lockMs: number;
  /** An open transaction in which nothing happens. The server then ends the connection. */
  idleInTransactionMs: number;
  /** Waiting for one of the pool's connections. */
  connectionMs: number;
}

/** A person is waiting, and each waiting request keeps a connection from somebody else. */
export const API_LIMITS: DatabaseLimits = {
  statementMs: 15_000, lockMs: 5_000, idleInTransactionMs: 15_000, connectionMs: 5_000,
};
/** Nobody is waiting, and exports or erasures of a large company take longer. */
export const WORKER_LIMITS: DatabaseLimits = {
  statementMs: 300_000, lockMs: 30_000, idleInTransactionMs: 60_000, connectionMs: 30_000,
};
/** Provided only to replace the limits of the API. */
export const DATABASE_LIMITS = Symbol('DATABASE_LIMITS');

@Injectable()
export class Database implements OnModuleDestroy {
  readonly kysely: Kysely<Schema>;
  private closed = false;
  /** Half of the connections at most for one company, so that the others always find one. */
  private readonly turns: Turns;

  constructor(
    @Inject(CONFIG) config: Config,
    @Optional() @Inject(DATABASE_LIMITS) limits: DatabaseLimits = API_LIMITS,
  ) {
    this.turns = new Turns(Math.ceil(config.DATABASE_POOL_MAX / 2), limits.connectionMs);
    const pool = new pg.Pool({
      connectionString: config.DATABASE_URL,
      max: config.DATABASE_POOL_MAX,
      connectionTimeoutMillis: limits.connectionMs,
      statement_timeout: limits.statementMs,
      lock_timeout: limits.lockMs,
      idle_in_transaction_session_timeout: limits.idleInTransactionMs,
    });
    // An idle client can be dropped by the server; the pool replaces it.
    pool.on('error', () => {});
    // So can one in use, between two statements. The next statement then fails; without a listener
    // the whole process would end.
    pool.on('connect', (client) => client.on('error', () => {}));
    this.kysely = new Kysely<Schema>({
      dialect: new PostgresDialect({
        pool: { connect: () => pool.connect().catch(noConnection), end: () => pool.end(), options: pool.options },
      }),
    });
  }

  /**
   * The only way to reach tenant data. The setting is local to the transaction, so it cannot
   * survive on a pooled connection. Never call it inside itself: the inner call would wait for a
   * connection while the outer one keeps its own.
   */
  async withTenant<T>(tenantId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    const release = await this.turns.take(tenantId);
    try {
      return await this.kysely.transaction().execute(async (tx) => {
        await setTenant(tx, tenantId);
        return work(tx);
      });
    } finally {
      release();
    }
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

/** pg reports a pool without a free connection only through its text. */
function noConnection(error: Error): never {
  throw /timeout exceeded when trying to connect|due to connection timeout/.test(error.message) ? busy() : error;
}

export async function setTenant(tx: Tx, tenantId: string): Promise<void> {
  await sql`select set_config('app.tenant_id', ${tenantId}, true)`.execute(tx);
}

async function setCustomer(tx: Tx, customerId: string): Promise<void> {
  if (!customerId) throw new Error('a portal transaction needs a customer');
  await sql`select set_config('app.customer_id', ${customerId}, true)`.execute(tx);
}
