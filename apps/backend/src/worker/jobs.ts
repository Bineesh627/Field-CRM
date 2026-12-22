import type { Queue } from 'bullmq';
import { sql } from 'kysely';
import { issueAuthToken } from '../kernel/auth/auth-tokens.js';
import { type Config, webUrl } from '../kernel/config.js';
import type { Database } from '../kernel/database/database.js';
import { AuditService } from '../modules/audit/audit.service.js';
import { LeadRecords } from '../modules/crm/lead-records.js';
import { CustomersService } from '../modules/customers/customers.service.js';
import { ImportProcessor } from '../modules/imports/import.processor.js';
import type { Mailer } from '../modules/notifications/mailer.js';
import { invitationMail, passwordResetMail } from '../modules/notifications/messages.js';

export interface WorkerDeps {
  config: Config;
  db: Database;
  mailer: Mailer;
}

export interface OutboxJob {
  tenantId: string;
  outboxId: string;
}

/** The only cross-tenant step. Everything after it runs under one tenant's context. */
export async function listTenantIds(db: Database): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`select list_tenant_ids() as id`.execute(db.kysely);
  return rows.map((row) => row.id);
}

/**
 * Moves committed outbox events to the queue (ADR-015). The job ID is the event ID, so a
 * crash between enqueueing and committing cannot duplicate a waiting job.
 */
export async function relayOutbox(db: Database, queue: Pick<Queue, 'add'>): Promise<number> {
  let published = 0;
  for (const tenantId of await listTenantIds(db)) {
    published += await db.withTenant(tenantId, async (tx) => {
      const events = await tx
        .selectFrom('outbox')
        .select('id')
        .where('published_at', 'is', null)
        .orderBy('created_at')
        .limit(100)
        .forUpdate()
        .skipLocked()
        .execute();
      for (const event of events) {
        await queue.add('outbox', { tenantId, outboxId: event.id } satisfies OutboxJob, {
          jobId: event.id,
          attempts: 5,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: { age: 3600 },
          removeOnFail: { age: 7 * 86400 },
        });
        await tx
          .updateTable('outbox')
          .set({ published_at: new Date() })
          .where('id', '=', event.id)
          .execute();
      }
      return events.length;
    });
  }
  return published;
}

function importProcessor(): ImportProcessor {
  const audit = new AuditService();
  return new ImportProcessor(new CustomersService(audit), new LeadRecords(), audit);
}

/** Called once a job has used up its attempts. */
export async function abandonOutboxJob(deps: WorkerDeps, job: OutboxJob): Promise<void> {
  await deps.db.withTenant(job.tenantId, async (tx) => {
    const event = await tx.selectFrom('outbox').select(['topic', 'payload'])
      .where('id', '=', job.outboxId).executeTakeFirst();
    if (event?.topic !== 'import.requested') return;
    const { importId } = event.payload as { importId: string };
    await importProcessor().abandon(tx, importId);
  });
}

/**
 * Tokens are created here, so no raw token is ever stored in the database or the queue. A
 * retry issues a fresh one and retires the previous one.
 */
export async function handleOutboxJob(deps: WorkerDeps, job: OutboxJob): Promise<void> {
  const mail = await deps.db.withTenant(job.tenantId, async (tx) => {
    const event = await tx
      .selectFrom('outbox')
      .select(['topic', 'payload'])
      .where('id', '=', job.outboxId)
      .executeTakeFirst();
    if (!event) return null;
    if (event.topic === 'import.requested') {
      const { importId } = event.payload as { importId: string };
      await importProcessor().run(tx, job.tenantId, importId);
      return null;
    }
    const { userId } = event.payload as { userId: string };
    const user = await tx
      .selectFrom('users')
      .select(['id', 'email', 'password_hash'])
      .where('id', '=', userId)
      .where('active', '=', true)
      .executeTakeFirst();
    if (!user?.email) return null;
    const tenant = await tx
      .selectFrom('tenants')
      .select('slug')
      .where('id', '=', job.tenantId)
      .executeTakeFirstOrThrow();
    const baseUrl = webUrl(deps.config, tenant.slug);

    if (event.topic === 'user.invited') {
      if (user.password_hash) return null;
      const token = await issueAuthToken(tx, job.tenantId, user.id, 'invitation');
      return invitationMail(user.email, baseUrl, token);
    }
    if (event.topic === 'auth.password_reset') {
      const token = await issueAuthToken(tx, job.tenantId, user.id, 'password_reset');
      return passwordResetMail(user.email, baseUrl, token);
    }
    throw new Error(`unknown outbox topic ${event.topic}`);
  });
  if (mail) await deps.mailer.send(mail);
}

/** Deletes expired keys, tokens, sessions and delivered events, one tenant at a time. */
export async function cleanup(deps: Pick<WorkerDeps, 'config' | 'db'>, now = new Date()): Promise<void> {
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
  for (const tenantId of await listTenantIds(deps.db)) {
    await deps.db.withTenant(tenantId, async (tx) => {
      await tx
        .deleteFrom('idempotency_keys')
        .where('created_at', '<', daysAgo(deps.config.IDEMPOTENCY_RETENTION_DAYS))
        .execute();
      await tx.deleteFrom('auth_tokens').where('expires_at', '<', daysAgo(7)).execute();
      // A whole family shares family_expires_at, so its rows leave together.
      await tx.deleteFrom('sessions').where('family_expires_at', '<', daysAgo(7)).execute();
      await tx.deleteFrom('outbox').where('published_at', '<', daysAgo(7)).execute();
    });
  }
}
