import type { Queue } from 'bullmq';
import { sql } from 'kysely';
import { issueAuthToken } from '../kernel/auth/auth-tokens.js';
import { randomToken, sha256 } from '../kernel/auth/crypto.js';
import { type Config, portalUrl, webUrl } from '../kernel/config.js';
import type { Database, Tx } from '../kernel/database/database.js';
import type { RedisService } from '../kernel/redis.js';
import type { Storage } from '../kernel/storage.js';
import { abandonRequest, runRequest } from '../modules/ai/generator.js';
import type { AiModel } from '../modules/ai/model.js';
import { AiError } from '../modules/ai/output.js';
import { expireSuggestions, proposeFollowUps, proposeSlaRisks } from '../modules/ai/rules.js';
import { AuditService } from '../modules/audit/audit.service.js';
import { InvoicesService } from '../modules/billing/invoices.service.js';
import { PricingService } from '../modules/billing/pricing.service.js';
import { RemindersService } from '../modules/billing/reminders.service.js';
import { TaxApprovalService } from '../modules/billing/tax-approval.service.js';
import { LeadRecords } from '../modules/crm/lead-records.js';
import { CustomersService } from '../modules/customers/customers.service.js';
import { ImportProcessor } from '../modules/imports/import.processor.js';
import { ItemsService } from '../modules/inventory/items.service.js';
import { StockService } from '../modules/inventory/stock.service.js';
import type { Mailer } from '../modules/notifications/mailer.js';
import {
  escalationMail, invitationMail, invoiceReminderMail, passwordResetMail, portalLinkMail,
} from '../modules/notifications/messages.js';
import { ExportsService } from '../modules/reports/exports.service.js';
import { expireTexts, runErasures } from '../modules/privacy/erasure.runner.js';
import { TicketsService } from '../modules/portal/tickets.service.js';
import { SlaService } from '../modules/sla/sla.service.js';
import { sendDue } from '../modules/whatsapp/delivery.service.js';
import { EventsService, requeueEvents } from '../modules/whatsapp/events.service.js';
import { ConsentsService } from '../modules/whatsapp/consents.service.js';
import { MessagesService } from '../modules/whatsapp/messages.service.js';
import type { WhatsAppProvider } from '../modules/whatsapp/provider.js';

export interface WorkerDeps {
  config: Config;
  db: Database;
  mailer: Mailer;
  redis: RedisService;
  storage: Pick<Storage, 'delete'>;
  whatsapp: WhatsAppProvider;
  /** Both are missing where the AI worker is not set up; requests then say so. */
  aiDb: Database | null;
  model: AiModel | null;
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
 * crash between enqueueing and committing cannot duplicate a waiting job. One company's failure
 * does not hold up the others.
 */
export async function relayOutbox(db: Database, queue: Pick<Queue, 'add'>): Promise<number> {
  let published = 0;
  const failures: unknown[] = [];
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
    }).catch((error: unknown) => {
      failures.push(error);
      return 0;
    });
  }
  if (failures.length) throw new AggregateError(failures, `relay failed: ${(failures[0] as Error).message}`);
  return published;
}

function remindersService(): RemindersService {
  const audit = new AuditService();
  const pricing = new PricingService();
  return new RemindersService(audit, new InvoicesService(audit, new CustomersService(audit), pricing, new TaxApprovalService(audit, pricing)));
}

/**
 * What time alone brings about: missed SLA targets, reservations past their date and reminders
 * that have come due. Every step can run twice, or at the same time as itself, without a second
 * effect. One company's failure does not hold up the others.
 */
export async function sweep(deps: Pick<WorkerDeps, 'db'>, now = new Date()): Promise<void> {
  const audit = new AuditService();
  const failures: unknown[] = [];
  for (const tenantId of await listTenantIds(deps.db)) {
    for (const step of [
      (tx: Tx) => new SlaService(audit).sweep(tx, tenantId, now),
      (tx: Tx) => new StockService(audit, new ItemsService(audit)).expireReservations(tx, now),
      (tx: Tx) => remindersService().sweep(tx, tenantId),
      (tx: Tx) => requeueEvents(tx, tenantId, now),
      (tx: Tx) => proposeSlaRisks(tx, tenantId, now),
      (tx: Tx) => proposeFollowUps(tx, tenantId, now),
      (tx: Tx) => expireSuggestions(tx, tenantId, now),
    ] satisfies Array<(tx: Tx) => Promise<unknown>>) {
      await deps.db.withTenant<unknown>(tenantId, step).catch((error: unknown) => failures.push(error));
    }
  }
  if (failures.length) throw new AggregateError(failures, `sweep failed: ${(failures[0] as Error).message}`);
}

/** Erases the customers whose waiting time is over, and their files. One company after another. */
export async function carryOutErasures(deps: Pick<WorkerDeps, 'db' | 'storage'>, now = new Date()): Promise<void> {
  const failures: unknown[] = [];
  for (const tenantId of await listTenantIds(deps.db)) {
    await runErasures(deps, new AuditService(), tenantId, now).catch((error: unknown) => failures.push(error));
  }
  if (failures.length) throw new AggregateError(failures, `erasing failed: ${(failures[0] as Error).message}`);
}

function whatsappEvents(deps: Pick<WorkerDeps, 'db' | 'redis'>): EventsService {
  const audit = new AuditService();
  const customers = new CustomersService(audit);
  const messages = new MessagesService(audit, customers);
  return new EventsService(deps.db, audit, messages, new TicketsService(deps.redis, audit), new ConsentsService(audit, customers, messages));
}

/** Sends the WhatsApp messages that are due, one company after another. */
export async function deliverMessages(deps: Pick<WorkerDeps, 'config' | 'db' | 'whatsapp'>, now = new Date()): Promise<number> {
  let sent = 0;
  const failures: unknown[] = [];
  for (const tenantId of await listTenantIds(deps.db)) {
    sent += await sendDue({ config: deps.config, db: deps.db, provider: deps.whatsapp }, tenantId, now).catch((error: unknown) => {
      failures.push(error);
      return 0;
    });
  }
  if (failures.length) throw new AggregateError(failures, `delivery failed: ${(failures[0] as Error).message}`);
  return sent;
}

function importProcessor(): ImportProcessor {
  const audit = new AuditService();
  return new ImportProcessor(new CustomersService(audit), new LeadRecords(), audit);
}

/** Called once a job has used up its attempts. */
export async function abandonOutboxJob(deps: WorkerDeps, job: OutboxJob, error?: Error): Promise<void> {
  await deps.db.withTenant(job.tenantId, async (tx) => {
    const event = await tx.selectFrom('outbox').select(['topic', 'payload'])
      .where('id', '=', job.outboxId).executeTakeFirst();
    if (event?.topic === 'import.requested') {
      await importProcessor().abandon(tx, (event.payload as { importId: string }).importId);
    }
    if (event?.topic === 'export.requested') {
      await new ExportsService(new AuditService()).abandon(tx, (event.payload as { exportId: string }).exportId);
    }
    if (event?.topic === 'whatsapp.event') {
      await whatsappEvents(deps).abandon(tx, (event.payload as { eventId: string }).eventId, error?.message ?? 'unknown');
    }
    if (event?.topic === 'ai.requested') {
      await abandonRequest(deps.db, job.tenantId, (event.payload as { runId: string }).runId, error instanceof AiError ? error.code : 'UNAVAILABLE');
    }
  });
}

/**
 * Tokens are created here, so no raw token is ever stored in the database or the queue. A
 * retry issues a fresh one and retires the previous one.
 */
export async function handleOutboxJob(deps: WorkerDeps, job: OutboxJob): Promise<void> {
  // These two open transactions of their own: one waits for the model, the other works in batches.
  const own = await deps.db.withTenant(job.tenantId, (tx) => tx.selectFrom('outbox').select(['topic', 'payload'])
    .where('id', '=', job.outboxId).where('topic', 'in', ['ai.requested', 'import.requested']).executeTakeFirst());
  if (own?.topic === 'ai.requested') return runRequest(deps, job.tenantId, (own.payload as { runId: string }).runId);
  if (own) return importProcessor().run(deps.db, job.tenantId, (own.payload as { importId: string }).importId);
  const mail = await deps.db.withTenant(job.tenantId, async (tx) => {
    const event = await tx
      .selectFrom('outbox')
      .select(['topic', 'payload'])
      .where('id', '=', job.outboxId)
      .executeTakeFirst();
    if (!event) return null;
    if (event.topic === 'whatsapp.event') {
      await whatsappEvents(deps).process(tx, job.tenantId, (event.payload as { eventId: string }).eventId);
      return null;
    }
    if (event.topic === 'portal.link_requested') {
      const { linkId } = event.payload as { linkId: string };
      return portalMail(deps, tx, job.tenantId, linkId);
    }
    if (event.topic === 'export.requested') {
      const { exportId } = event.payload as { exportId: string };
      await new ExportsService(new AuditService()).run(tx, job.tenantId, exportId);
      return null;
    }
    if (event.topic === 'invoice.reminder') {
      const { reminderId } = event.payload as { reminderId: string };
      const reminder = await remindersService().mailFor(tx, reminderId);
      return reminder && invoiceReminderMail(reminder);
    }
    if (event.topic === 'sla.escalated') {
      const { escalationId, userId } = event.payload as { escalationId: string; userId: string };
      const alert = await new SlaService(new AuditService()).mailFor(tx, escalationId, userId);
      return alert && escalationMail({ ...alert, baseUrl: webUrl(deps.config, alert.slug) });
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

/**
 * The link's token is made here, at sending time. A retry replaces it, so only the newest email
 * works. A link revoked or expired while it waited is not sent.
 */
async function portalMail(deps: WorkerDeps, tx: Tx, tenantId: string, linkId: string) {
  const link = await tx.selectFrom('portal_links as l')
    .innerJoin('customers as c', (join) => join.onRef('c.tenant_id', '=', 'l.tenant_id').onRef('c.id', '=', 'l.customer_id'))
    .innerJoin('tenants as t', 't.id', 'l.tenant_id')
    .select(['l.sent_to', 'l.expires_at', 't.slug', 't.name', 't.timezone'])
    .where('l.tenant_id', '=', tenantId)
    .where('l.id', '=', linkId)
    .where('l.revoked_at', 'is', null)
    .where('l.expires_at', '>', new Date())
    .where('c.archived_at', 'is', null)
    .executeTakeFirst();
  if (!link?.sent_to) return null;
  const token = randomToken();
  await tx.updateTable('portal_links').set({ token_hash: sha256(token) })
    .where('tenant_id', '=', tenantId).where('id', '=', linkId).execute();
  const until = new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'long', timeStyle: 'short', timeZone: link.timezone,
  }).format(link.expires_at);
  return portalLinkMail(link.sent_to, link.name, portalUrl(deps.config, link.slug, token), until);
}

/**
 * Deletes expired keys, tokens, sessions, delivered events and old texts, one tenant at a time.
 * One company's failure does not hold up the others.
 */
export async function cleanup(deps: Pick<WorkerDeps, 'config' | 'db'>, now = new Date()): Promise<void> {
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const failures: unknown[] = [];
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
      await tx.deleteFrom('portal_sessions').where('expires_at', '<', daysAgo(7)).execute();
      await new ExportsService(new AuditService()).expire(tx, now);
      // The messages stay, and with them what makes a late repeat harmless.
      await tx.deleteFrom('webhook_events').where('status', '=', 'processed').where('processed_at', '<', daysAgo(30)).execute();
      await tx.deleteFrom('bot_sessions').where('expires_at', '<', now).execute();
    }).catch((error: unknown) => failures.push(error));
    await deps.db.withTenant(tenantId, (tx) => expireTexts(tx, new AuditService(), tenantId))
      .catch((error: unknown) => failures.push(error));
  }
  if (failures.length) throw new AggregateError(failures, `cleanup failed: ${(failures[0] as Error).message}`);
}
