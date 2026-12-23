import { Injectable } from '@nestjs/common';
import type { Asset } from '@core-field/shared-types';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import { assignedCustomerIds, limitedTo } from '../../kernel/auth/scope.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import { nextNumber } from '../../kernel/number-sequence.js';
import { contains, pageBounds, toPage } from '../../kernel/paging.js';
import { patch, trimmed } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { CustomersService } from '../customers/customers.service.js';
import type { AssetQuery, CreateAssetDto, UpdateAssetDto } from './dto.js';

const SORT_COLUMNS = {
  createdAt: 'created_at', name: 'name', code: 'code', installedOn: 'installed_on',
} as const;

@Injectable()
export class AssetsService {
  constructor(
    private readonly audit: AuditService,
    private readonly customers: CustomersService,
  ) {}

  async list(tx: Tx, staff: Principal, query: AssetQuery) {
    const limited = limitedTo(staff, 'asset.view');
    const { offset, fetch } = pageBounds(query);
    const ascending = query.sort === 'name' || query.sort === 'code';
    let select = tx.selectFrom('assets').selectAll()
      .orderBy(SORT_COLUMNS[query.sort ?? 'createdAt'],
        sql`${sql.raw(query.order ?? (ascending ? 'asc' : 'desc'))} nulls last`)
      .orderBy('id').offset(offset).limit(fetch);
    if (limited) select = select.where('customer_id', 'in', assignedCustomerIds(tx, limited));
    if (query.customerId) select = select.where('customer_id', '=', query.customerId);
    if (!query.includeArchived) select = select.where('archived_at', 'is', null);
    if (query.q) {
      const term = contains(query.q.trim());
      select = select.where((eb) => eb.or([eb('name', 'ilike', term), eb('code', 'ilike', term)]));
    }
    const rows = (await select.execute()).map(view);
    return toPage(await this.withCustomerNames(tx, staff, rows), query);
  }

  async get(tx: Tx, staff: Principal, id: string) {
    const asset = view(await this.find(tx, id, limitedTo(staff, 'asset.view')));
    const [named] = await this.withCustomerNames(tx, staff, [asset]);
    return named!;
  }

  private async withCustomerNames(tx: Tx, staff: Principal, assets: Array<ReturnType<typeof view>>): Promise<Asset[]> {
    if (!assets.length || staff.permissions['customer.view'] !== 'all') return assets;
    const customers = await tx.selectFrom('customers').select(['id', 'name'])
      .where('id', 'in', assets.map((a) => a.customerId)).execute();
    const names = new Map(customers.map((c) => [c.id, c.name]));
    return assets.map((a) => ({ ...a, customerName: names.get(a.customerId)! }));
  }

  async create(tx: Tx, staff: Principal, dto: CreateAssetDto, meta: RequestMeta) {
    const limited = limitedTo(staff, 'asset.edit');
    if (limited) {
      const assigned = await assignedCustomerIds(tx, limited)
        .where('jobs.customer_id', '=', dto.customerId).executeTakeFirst();
      if (!assigned) throw notFound();
    }
    await this.customers.require(tx, dto.customerId);
    if (dto.locationId) await this.assertLocation(tx, dto.customerId, dto.locationId);
    const code = dto.code?.trim() || `AST-${(await nextNumber(tx, staff.tenantId, 'asset')).padStart(6, '0')}`;
    const row = await tx
      .insertInto('assets')
      .values({
        tenant_id: staff.tenantId,
        customer_id: dto.customerId,
        location_id: dto.locationId ?? null,
        code,
        name: dto.name.trim(),
        attributes: attributes(dto.attributes ?? {}),
        installed_on: dto.installedOn ?? null,
        archived_at: null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'asset.created', 'asset', row.id, meta, { customerId: dto.customerId });
    return view(row);
  }

  async update(tx: Tx, staff: Principal, id: string, dto: UpdateAssetDto, meta: RequestMeta) {
    const asset = await this.find(tx, id, limitedTo(staff, 'asset.edit'), true);
    if (asset.version !== dto.version) throw versionConflict(asset.version);
    if (dto.locationId) await this.assertLocation(tx, asset.customer_id, dto.locationId);
    const changes = patch(dto, {
      locationId: 'location_id', code: 'code', name: 'name', installedOn: 'installed_on',
    });
    if (dto.attributes) changes['attributes'] = attributes(dto.attributes);
    if (Object.keys(changes).length) {
      await tx.updateTable('assets').set(changes).where('id', '=', id).execute();
    }
    await this.audit.byStaff(tx, staff, 'asset.updated', 'asset', id, meta, { fields: Object.keys(changes) });
    return view(await this.find(tx, id, null));
  }

  async setArchived(tx: Tx, staff: Principal, id: string, version: number, archived: boolean, meta: RequestMeta) {
    const asset = await this.find(tx, id, null, true);
    if (asset.version !== version) throw versionConflict(asset.version);
    await tx.updateTable('assets').set({ archived_at: archived ? new Date() : null }).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, archived ? 'asset.archived' : 'asset.restored', 'asset', id, meta);
    return view(await this.find(tx, id, null));
  }

  /** For jobs: the asset must belong to the job's customer and be in service. */
  async requireForCustomer(tx: Tx, customerId: string, assetId: string): Promise<void> {
    const asset = await tx.selectFrom('assets').select(['customer_id', 'archived_at'])
      .where('id', '=', assetId).executeTakeFirst();
    if (!asset) throw notFound();
    if (asset.customer_id !== customerId) {
      throw new AppError(409, 'ASSET_CUSTOMER_MISMATCH', 'This asset belongs to another customer.');
    }
    if (asset.archived_at) throw new AppError(409, 'ASSET_ARCHIVED', 'This asset is archived.');
  }

  private async assertLocation(tx: Tx, customerId: string, locationId: string): Promise<void> {
    const location = await tx.selectFrom('customer_locations').select('id')
      .where('id', '=', locationId).where('customer_id', '=', customerId)
      .where('archived_at', 'is', null).executeTakeFirst();
    if (!location) throw invalid('The location does not belong to this customer.');
  }

  private async find(tx: Tx, id: string, limited: string | null, lock = false) {
    let query = tx.selectFrom('assets').selectAll().where('id', '=', id);
    if (limited) query = query.where('customer_id', 'in', assignedCustomerIds(tx, limited));
    if (lock) query = query.forUpdate();
    const row = await query.executeTakeFirst();
    if (!row) throw notFound();
    return row;
  }
}

function attributes(value: Record<string, unknown>): string {
  const text = JSON.stringify(value);
  if (text.length > 10_000) throw invalid('Asset attributes are too large.');
  return text;
}

function view(row: {
  id: string; customer_id: string; location_id: string | null; code: string; name: string;
  attributes: unknown; installed_on: string | null; archived_at: Date | null; version: number;
}) {
  return {
    id: row.id,
    customerId: row.customer_id,
    locationId: row.location_id,
    code: row.code,
    name: trimmed(row.name),
    attributes: row.attributes,
    installedOn: row.installed_on,
    archived: row.archived_at !== null,
    version: row.version,
  };
}
