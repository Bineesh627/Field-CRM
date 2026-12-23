import { Inject, Injectable } from '@nestjs/common';
import type { SyncJob, SyncSnapshot, SyncVan, Workflow } from '@core-field/shared-types';
import type { StatusCategory } from '@core-field/validation';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import { CONFIG, type Config } from '../../kernel/config.js';
import type { Tx } from '../../kernel/database/database.js';
import { readingView } from '../jobs/field-records.service.js';
import { FINISHED } from '../workflows/form-fields.js';
import { CatalogService } from '../workflows/catalog.service.js';
import { WorkflowsService } from '../workflows/workflows.service.js';

const DAY = 86_400_000;
const MAX_JOBS = 200;
/** What is in the van always comes first. */
const MAX_ITEMS = 2000;

/**
 * Everything one phone needs for its offline window, and nothing about anyone else's work.
 * It is always complete, so a job missing from it is a job to remove from the phone.
 */
@Injectable()
export class SnapshotService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly catalog: CatalogService,
    private readonly workflows: WorkflowsService,
  ) {}

  async build(tx: Tx, staff: Principal): Promise<SyncSnapshot> {
    const now = Date.now();
    const jobs = await this.jobs(tx, staff, now);
    const kept = jobs.slice(0, MAX_JOBS);
    return {
      serverTime: new Date(now).toISOString(),
      offlineWindowDays: this.config.OFFLINE_WINDOW_DAYS,
      truncated: jobs.length > MAX_JOBS,
      jobs: await this.describe(tx, staff, kept),
      workflows: (await Promise.all(
        unique(kept.map((j) => j.workflow_id)).map((id) => this.workflows.get(tx, id)))) as Workflow[],
      forms: (await Promise.all(
        unique(kept.map((j) => j.form_template_id)).map((id) => this.catalog.getForm(tx, id)))),
      van: await this.van(tx, staff),
      reviews: await this.reviews(tx, staff, now),
    };
  }

  /** The caller's own bookings only, even for someone who may see every job. */
  private jobs(tx: Tx, staff: Principal, now: number) {
    return tx.selectFrom('jobs')
      .innerJoin('workflow_statuses', 'workflow_statuses.id', 'jobs.status_id')
      .innerJoin('job_types', 'job_types.id', 'jobs.job_type_id')
      .innerJoin('job_assignments', (join) => join
        .onRef('job_assignments.job_id', '=', 'jobs.id')
        .on('job_assignments.user_id', '=', staff.userId)
        .on('job_assignments.active', '=', true))
      .innerJoin('customers', 'customers.id', 'jobs.customer_id')
      .leftJoin('customer_locations', 'customer_locations.id', 'jobs.location_id')
      .selectAll('jobs')
      .select([
        'workflow_statuses.label', 'workflow_statuses.category', 'job_types.name as type_name',
        'customers.name as customer_name', 'customers.phone as customer_phone',
        'customers.address as customer_address', 'customers.lat as customer_lat', 'customers.lng as customer_lng',
        'customer_locations.label as site_label', 'customer_locations.address as site_address',
        'customer_locations.lat as site_lat', 'customer_locations.lng as site_lng',
        sql<Date>`lower(job_assignments.during)`.as('booked_from'),
        sql<Date>`upper(job_assignments.during)`.as('booked_to'),
      ])
      .where((eb) => eb.or([
        eb.and([
          eb('workflow_statuses.category', 'not in', ['done', 'cancelled']),
          eb(sql<Date>`lower(job_assignments.during)`, '<', new Date(now + this.config.OFFLINE_WINDOW_DAYS * DAY)),
        ]),
        // Finished today: shown as confirmed, and still open to a customer survey.
        eb.and([
          eb('workflow_statuses.category', '=', 'done'),
          eb('jobs.actual_completed_at', '>', new Date(now - DAY)),
        ]),
      ]))
      .orderBy('booked_from').orderBy('jobs.id')
      .limit(MAX_JOBS + 1)
      .execute();
  }

  private async describe(
    tx: Tx, staff: Principal, jobs: Awaited<ReturnType<SnapshotService['jobs']>>,
  ): Promise<SyncJob[]> {
    if (!jobs.length) return [];
    const ids = jobs.map((j) => j.id);
    const answers = await tx.selectFrom('job_form_responses').select(['job_id', 'answers', 'version'])
      .where('job_id', 'in', ids).execute();
    const files = await tx.selectFrom('attachments')
      .select(['id', 'job_id', 'kind', 'field_key', 'sha256', 'upload_state', 'captured_at'])
      .where('job_id', 'in', ids).where('superseded_at', 'is', null)
      .orderBy('received_at').orderBy('id').execute();
    const extra = await tx.selectFrom('extra_work').select(['id', 'job_id', 'description', 'amount', 'status'])
      .where('job_id', 'in', ids).orderBy('created_at').orderBy('id').execute();
    const readings = await tx.selectFrom('job_readings').selectAll()
      .where('job_id', 'in', ids).orderBy('captured_at').orderBy('id').execute();
    const surveys = await tx.selectFrom('job_surveys').select('job_id').where('job_id', 'in', ids).execute();
    const used = await tx.selectFrom('stock_movements as m')
      .innerJoin('items as i', (join) => join.onRef('i.tenant_id', '=', 'm.tenant_id').onRef('i.id', '=', 'm.item_id'))
      .select(['m.id', 'm.job_id', 'm.qty', 'm.at', 'i.sku', 'i.name', 'i.unit', sql<boolean>`false`.as('held')])
      .where('m.job_id', 'in', ids).where('m.actor_id', '=', staff.userId).where('m.reason', '=', 'use')
      .unionAll(tx.selectFrom('stock_use_holds as h')
        .innerJoin('items as i', (join) => join.onRef('i.tenant_id', '=', 'h.tenant_id').onRef('i.id', '=', 'h.item_id'))
        .select(['h.id', 'h.job_id', 'h.qty', 'h.used_at as at', 'i.sku', 'i.name', 'i.unit', sql<boolean>`true`.as('held')])
        .where('h.job_id', 'in', ids).where('h.used_by', '=', staff.userId).where('h.status', '=', 'held'))
      .orderBy('at').orderBy('id').execute();
    const assetIds = unique(jobs.map((j) => j.asset_id));
    const assets = assetIds.length
      ? await tx.selectFrom('assets').select(['id', 'code', 'name', 'attributes', 'installed_on'])
          .where('id', 'in', assetIds).execute()
      : [];
    const contacts = await tx.selectFrom('customer_contacts').select(['customer_id', 'name', 'phone'])
      .where('customer_id', 'in', unique(jobs.map((j) => j.customer_id)))
      .where('is_primary', '=', true).where('archived_at', 'is', null).execute();
    const seesExtraWork = Boolean(staff.permissions['extra_work.view']);

    return jobs.map((job) => {
      // Contact details end with the job, as they do on every other screen for a worker.
      const open = !FINISHED.has(job.category);
      const contact = contacts.find((c) => c.customer_id === job.customer_id);
      const asset = assets.find((a) => a.id === job.asset_id);
      const own = job.site_address !== null;
      const response = answers.find((a) => a.job_id === job.id);
      const work = extra.filter((e) => e.job_id === job.id);
      return {
        id: job.id, number: String(job.number), version: job.version,
        status: { id: job.status_id, label: job.label, category: job.category as StatusCategory },
        workflowId: job.workflow_id, typeName: job.type_name, formTemplateId: job.form_template_id,
        description: job.description, priority: job.priority,
        startsAt: job.booked_from.toISOString(), endsAt: job.booked_to.toISOString(),
        exception: staff.permissions['exception.view'] ? job.exception : null,
        completedAt: job.actual_completed_at?.toISOString() ?? null,
        scope: {
          description: job.description, assetId: job.asset_id, jobTypeId: job.job_type_id,
          extraWork: work.filter((e) => e.status === 'approved').map((e) => ({ id: e.id, amount: e.amount })),
        },
        customer: open ? { name: job.customer_name, phone: job.customer_phone } : null,
        contact: open && contact ? { name: contact.name, phone: contact.phone } : null,
        site: open
          ? {
              label: job.site_label,
              address: own ? job.site_address : job.customer_address,
              lat: num(own ? job.site_lat : job.customer_lat),
              lng: num(own ? job.site_lng : job.customer_lng),
            }
          : null,
        asset: asset
          ? { id: asset.id, code: asset.code, name: asset.name, attributes: asset.attributes, installedOn: asset.installed_on }
          : null,
        answers: (response?.answers ?? {}) as Record<string, unknown>,
        answersVersion: response?.version ?? 0,
        attachments: files.filter((f) => f.job_id === job.id).map((f) => ({
          id: f.id, kind: f.kind, fieldKey: f.field_key,
          sha256: f.sha256, state: f.upload_state, capturedAt: f.captured_at.toISOString(),
        })),
        extraWork: seesExtraWork
          ? work.map((e) => ({ id: e.id, description: e.description, amount: e.amount, status: e.status }))
          : [],
        readings: readings.filter((r) => r.job_id === job.id).map(readingView),
        partsUsed: used.filter((u) => u.job_id === job.id)
          .map(({ id, sku, name, unit, qty, held }) => ({ id, sku, name, unit, qty, held })),
        surveyed: surveys.some((s) => s.job_id === job.id),
      };
    });
  }

  private async van(tx: Tx, staff: Principal): Promise<SyncVan | null> {
    if (!staff.permissions['inventory.use']) return null;
    const van = await tx.selectFrom('stock_locations').select(['id', 'name'])
      .where('user_id', '=', staff.userId).where('archived_at', 'is', null).executeTakeFirst();
    if (!van) return null;
    const items = await tx.selectFrom('items as i')
      .leftJoin('stock_balances as b', (join) => join
        .onRef('b.tenant_id', '=', 'i.tenant_id').onRef('b.item_id', '=', 'i.id').on('b.location_id', '=', van.id))
      .select(['i.id', 'i.sku', 'i.name', 'i.unit', sql<string>`coalesce(b.on_hand, 0)::numeric(14,3)`.as('on_hand')])
      .where('i.archived_at', 'is', null)
      .orderBy(sql`coalesce(b.on_hand, 0) > 0`, 'desc').orderBy('i.sku').limit(MAX_ITEMS).execute();
    return {
      locationId: van.id, name: van.name,
      items: items.map((i) => ({ id: i.id, sku: i.sku, name: i.name, unit: i.unit, onHand: i.on_hand })),
    };
  }

  private async reviews(tx: Tx, staff: Principal, now: number): Promise<SyncSnapshot['reviews']> {
    const rows = await tx.selectFrom('sync_reviews').innerJoin('jobs', 'jobs.id', 'sync_reviews.job_id')
      .select([
        'sync_reviews.id', 'sync_reviews.job_id', 'jobs.number', 'reason', 'status', 'resolution_note',
        'sync_reviews.created_at',
      ])
      .where('submitted_by', '=', staff.userId)
      .where((eb) => eb.or([
        eb('status', '=', 'open'),
        eb('resolved_at', '>', new Date(now - this.config.OFFLINE_WINDOW_DAYS * DAY)),
      ]))
      .orderBy('sync_reviews.created_at', 'desc').orderBy('sync_reviews.id').limit(50).execute();
    return rows.map((r) => ({
      id: r.id, jobId: r.job_id, jobNumber: String(r.number), reason: r.reason, status: r.status,
      note: r.resolution_note, createdAt: r.created_at.toISOString(),
    }));
  }
}

const num = (value: string | null) => (value === null ? null : Number(value));
const unique = <T>(values: Array<T | null>) => [...new Set(values.filter((v): v is T => v !== null))];
