import { Injectable } from '@nestjs/common';
import type { Page } from '@core-field/shared-types';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import { assignedCustomerIds, limitedTo } from '../../kernel/auth/scope.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, forbidden, notFound, versionConflict } from '../../kernel/errors.js';
import { contains, pageBounds, toPage } from '../../kernel/paging.js';
import { patch, trimmed } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type {
  CreateContactDto,
  CreateCustomerDto,
  CreateLocationDto,
  CustomerQuery,
  UpdateContactDto,
  UpdateCustomerDto,
  UpdateLocationDto,
} from './dto.js';

export interface CustomerMatch {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  archived: boolean;
}

export interface NewCustomer {
  name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  lat?: number | null;
  lng?: number | null;
  notes?: string | null;
}

export const duplicateCustomer = (matches: CustomerMatch[]) =>
  new AppError(409, 'DUPLICATE_CUSTOMER', 'A customer with this phone or email already exists.', {
    matches,
  });

const CUSTOMER_COLUMNS = [
  'id', 'name', 'phone', 'email', 'address', 'lat', 'lng', 'notes', 'archived_at', 'erased_at', 'version',
  'created_at',
] as const;

const SORT_COLUMNS = { createdAt: 'created_at', name: 'name' } as const;

@Injectable()
export class CustomersService {
  constructor(private readonly audit: AuditService) {}

  async list(tx: Tx, staff: Principal, query: CustomerQuery): Promise<Page<ReturnType<typeof view>>> {
    const limited = limitedTo(staff, 'customer.view');
    const { offset, fetch } = pageBounds(query);
    let select = tx
      .selectFrom('customers')
      .select(CUSTOMER_COLUMNS)
      .orderBy(SORT_COLUMNS[query.sort ?? 'createdAt'], query.order ?? (query.sort === 'name' ? 'asc' : 'desc'))
      .orderBy('id')
      .offset(offset)
      .limit(fetch);
    if (limited) select = select.where('id', 'in', assignedCustomerIds(tx, limited));
    if (!query.includeArchived) select = select.where('archived_at', 'is', null);
    if (query.q) {
      const term = contains(query.q.trim());
      select = select.where((eb) =>
        eb.or([eb('name', 'ilike', term), eb('phone', 'ilike', term), eb(sql<string>`email::text`, 'ilike', term)]),
      );
    }
    return toPage((await select.execute()).map(view), query);
  }

  /** A customer with their contacts and locations, within the caller's scope. */
  async get(tx: Tx, staff: Principal, id: string) {
    await this.assertVisible(tx, id, limitedTo(staff, 'customer.view'));
    return this.detail(tx, id);
  }

  private async detail(tx: Tx, id: string) {
    const customer = await tx
      .selectFrom('customers')
      .select(CUSTOMER_COLUMNS)
      .where('id', '=', id)
      .executeTakeFirst();
    if (!customer) throw notFound();
    const contacts = await tx
      .selectFrom('customer_contacts')
      .selectAll()
      .where('customer_id', '=', id)
      .where('archived_at', 'is', null)
      .orderBy('is_primary', 'desc')
      .orderBy('name')
      .execute();
    const locations = await tx
      .selectFrom('customer_locations')
      .selectAll()
      .where('customer_id', '=', id)
      .where('archived_at', 'is', null)
      .orderBy('is_primary', 'desc')
      .orderBy('label')
      .execute();
    return { ...view(customer), contacts: contacts.map(contactView), locations: locations.map(locationView) };
  }

  /** For other modules: the record must exist and, unless allowed, not be archived. */
  async require(tx: Tx, id: string, { allowArchived = false } = {}) {
    const customer = await tx
      .selectFrom('customers')
      .select(CUSTOMER_COLUMNS)
      .where('id', '=', id)
      .executeTakeFirst();
    if (!customer) throw notFound();
    if (!allowArchived && customer.archived_at) {
      throw new AppError(409, 'CUSTOMER_ARCHIVED', 'This customer is archived.');
    }
    return customer;
  }

  /**
   * Serialises customer creation in one tenant until the transaction ends, so two requests
   * cannot both find no duplicate and both insert.
   */
  async lockForDuplicateCheck(tx: Tx, tenantId: string): Promise<void> {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`customers:${tenantId}`}, 0))`.execute(tx);
  }

  /**
   * Customers sharing a phone or email, directly or through a contact. A record with neither
   * is compared by exact name and address, so repeating an import adds nothing.
   */
  async findMatches(tx: Tx, input: NewCustomer): Promise<CustomerMatch[]> {
    const phone = input.phone?.trim() || null;
    const email = input.email?.trim() || null;
    let query = tx
      .selectFrom('customers')
      .select(['id', 'name', 'phone', 'email', 'archived_at'])
      .orderBy('created_at')
      .limit(10);
    if (phone || email) {
      query = query.where((eb) => {
        const either = [];
        if (phone) {
          const digits = sql<string>`normalize_phone(${phone})`;
          either.push(eb('phone_normalized', '=', digits));
          either.push(
            eb('id', 'in', eb.selectFrom('customer_contacts').select('customer_id')
              .where('archived_at', 'is', null).where('phone_normalized', '=', digits)),
          );
        }
        if (email) {
          either.push(eb('email', '=', email));
          either.push(
            eb('id', 'in', eb.selectFrom('customer_contacts').select('customer_id')
              .where('archived_at', 'is', null).where('email', '=', email)),
          );
        }
        return eb.or(either);
      });
    } else {
      query = query
        .where(sql<string>`lower(name)`, '=', input.name.trim().toLowerCase())
        .where(sql<string>`lower(coalesce(address, ''))`, '=', (input.address ?? '').trim().toLowerCase());
    }
    return (await query.execute()).map((row) => ({
      id: row.id,
      name: row.name,
      phone: row.phone,
      email: row.email,
      archived: row.archived_at !== null,
    }));
  }

  /** Inserts without a duplicate check. Call only after one, under the same lock. */
  async insert(tx: Tx, staff: Pick<Principal, 'tenantId' | 'userId'>, input: NewCustomer): Promise<string> {
    const { id } = await tx
      .insertInto('customers')
      .values({
        tenant_id: staff.tenantId,
        name: input.name.trim(),
        phone: trimmed(input.phone),
        email: trimmed(input.email),
        address: trimmed(input.address),
        lat: input.lat ?? null,
        lng: input.lng ?? null,
        notes: trimmed(input.notes),
        archived_at: null,
        created_by: staff.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  }

  async create(tx: Tx, staff: Principal, dto: CreateCustomerDto, meta: RequestMeta) {
    // An assigned-scope editor has no assignment to a customer that does not exist yet.
    if (limitedTo(staff, 'customer.edit')) throw forbidden();
    if (!dto.allowDuplicate) {
      await this.lockForDuplicateCheck(tx, staff.tenantId);
      const matches = await this.findMatches(tx, dto);
      // Without a phone or email there is nothing reliable to warn about.
      if (matches.length && (dto.phone || dto.email)) throw duplicateCustomer(matches);
    }
    const id = await this.insert(tx, staff, dto);
    await this.audit.byStaff(tx, staff, 'customer.created', 'customer', id, meta,
      dto.allowDuplicate ? { allowDuplicate: true } : {});
    return this.detail(tx, id);
  }

  async update(tx: Tx, staff: Principal, id: string, dto: UpdateCustomerDto, meta: RequestMeta) {
    await this.assertVisible(tx, id, limitedTo(staff, 'customer.edit'));
    const changes = patch(dto, {
      name: 'name', phone: 'phone', email: 'email', address: 'address', lat: 'lat', lng: 'lng',
      notes: 'notes',
    });
    await this.writeVersioned(tx, 'customers', id, dto.version, changes);
    await this.audit.byStaff(tx, staff, 'customer.updated', 'customer', id, meta, {
      fields: Object.keys(changes),
    });
    return this.detail(tx, id);
  }

  async setArchived(tx: Tx, staff: Principal, id: string, version: number, archived: boolean, meta: RequestMeta) {
    await this.writeVersioned(tx, 'customers', id, version, {
      archived_at: archived ? new Date() : null,
    });
    await this.audit.byStaff(tx, staff, archived ? 'customer.archived' : 'customer.restored', 'customer', id, meta);
    return this.detail(tx, id);
  }

  async addContact(tx: Tx, staff: Principal, customerId: string, dto: CreateContactDto, meta: RequestMeta) {
    await this.assertVisible(tx, customerId, limitedTo(staff, 'customer.edit'));
    await this.require(tx, customerId);
    if (dto.isPrimary) await this.clearPrimary(tx, 'customer_contacts', customerId);
    const row = await tx
      .insertInto('customer_contacts')
      .values({
        tenant_id: staff.tenantId,
        customer_id: customerId,
        name: dto.name.trim(),
        title: trimmed(dto.title),
        phone: trimmed(dto.phone),
        email: trimmed(dto.email),
        is_primary: dto.isPrimary ?? false,
        archived_at: null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'customer.contact_added', 'customer', customerId, meta, { contactId: row.id });
    return contactView(row);
  }

  async updateContact(
    tx: Tx, staff: Principal, customerId: string, contactId: string, dto: UpdateContactDto, meta: RequestMeta,
  ) {
    await this.assertVisible(tx, customerId, limitedTo(staff, 'customer.edit'));
    const changes = patch(dto, {
      name: 'name', title: 'title', phone: 'phone', email: 'email', isPrimary: 'is_primary',
    });
    if (dto.archived !== undefined) changes['archived_at'] = dto.archived ? new Date() : null;
    if (dto.isPrimary) await this.clearPrimary(tx, 'customer_contacts', customerId, contactId);
    await this.writeChild(tx, 'customer_contacts', customerId, contactId, dto.version, changes);
    await this.audit.byStaff(tx, staff, 'customer.contact_updated', 'customer', customerId, meta, { contactId });
    const row = await tx.selectFrom('customer_contacts').selectAll().where('id', '=', contactId).executeTakeFirstOrThrow();
    return contactView(row);
  }

  async addLocation(tx: Tx, staff: Principal, customerId: string, dto: CreateLocationDto, meta: RequestMeta) {
    await this.assertVisible(tx, customerId, limitedTo(staff, 'customer.edit'));
    await this.require(tx, customerId);
    if (dto.isPrimary) await this.clearPrimary(tx, 'customer_locations', customerId);
    const row = await tx
      .insertInto('customer_locations')
      .values({
        tenant_id: staff.tenantId,
        customer_id: customerId,
        label: dto.label.trim(),
        address: dto.address.trim(),
        lat: dto.lat ?? null,
        lng: dto.lng ?? null,
        is_primary: dto.isPrimary ?? false,
        archived_at: null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'customer.location_added', 'customer', customerId, meta, { locationId: row.id });
    return locationView(row);
  }

  async updateLocation(
    tx: Tx, staff: Principal, customerId: string, locationId: string, dto: UpdateLocationDto, meta: RequestMeta,
  ) {
    await this.assertVisible(tx, customerId, limitedTo(staff, 'customer.edit'));
    const changes = patch(dto, {
      label: 'label', address: 'address', lat: 'lat', lng: 'lng', isPrimary: 'is_primary',
    });
    if (dto.archived !== undefined) changes['archived_at'] = dto.archived ? new Date() : null;
    if (dto.isPrimary) await this.clearPrimary(tx, 'customer_locations', customerId, locationId);
    await this.writeChild(tx, 'customer_locations', customerId, locationId, dto.version, changes);
    await this.audit.byStaff(tx, staff, 'customer.location_updated', 'customer', customerId, meta, { locationId });
    const row = await tx.selectFrom('customer_locations').selectAll().where('id', '=', locationId).executeTakeFirstOrThrow();
    return locationView(row);
  }

  /** 404 both when the customer does not exist and when the caller may not see it. */
  private async assertVisible(tx: Tx, id: string, limited: string | null): Promise<void> {
    let query = tx.selectFrom('customers').select('id').where('id', '=', id);
    if (limited) query = query.where('id', 'in', assignedCustomerIds(tx, limited));
    if (!(await query.executeTakeFirst())) throw notFound();
  }

  /** The version check and the write are one statement, so a stale copy cannot slip through. */
  private async writeVersioned(
    tx: Tx, table: 'customers', id: string, version: number, changes: Record<string, unknown>,
  ): Promise<void> {
    const updated = await tx
      .updateTable(table)
      // An update with no columns still checks and advances the version.
      .set(Object.keys(changes).length ? changes : { updated_at: sql`now()` } as never)
      .where('id', '=', id)
      .where('version', '=', version)
      .returning('id')
      .executeTakeFirst();
    if (updated) return;
    const current = await tx.selectFrom(table).select('version').where('id', '=', id).executeTakeFirst();
    if (!current) throw notFound();
    throw versionConflict(current.version);
  }

  private async writeChild(
    tx: Tx,
    table: 'customer_contacts' | 'customer_locations',
    customerId: string,
    id: string,
    version: number,
    changes: Record<string, unknown>,
  ): Promise<void> {
    const current = await tx
      .selectFrom(table)
      .select('version')
      .where('id', '=', id)
      .where('customer_id', '=', customerId)
      .forUpdate()
      .executeTakeFirst();
    if (!current) throw notFound();
    if (current.version !== version) throw versionConflict(current.version);
    if (Object.keys(changes).length) {
      await tx.updateTable(table).set(changes).where('id', '=', id).execute();
    }
  }

  private async clearPrimary(
    tx: Tx, table: 'customer_contacts' | 'customer_locations', customerId: string, except?: string,
  ): Promise<void> {
    let query = tx.updateTable(table).set({ is_primary: false })
      .where('customer_id', '=', customerId).where('is_primary', '=', true);
    if (except) query = query.where('id', '!=', except);
    await query.execute();
  }
}

interface CustomerRow {
  id: string; name: string; phone: string | null; email: string | null; address: string | null;
  lat: string | null; lng: string | null; notes: string | null; archived_at: Date | null; erased_at: Date | null;
  version: number; created_at: Date;
}

const num = (value: string | null) => (value === null ? null : Number(value));

export function view(row: CustomerRow) {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    address: row.address,
    lat: num(row.lat),
    lng: num(row.lng),
    notes: row.notes,
    archived: row.archived_at !== null,
    erased: row.erased_at !== null,
    version: row.version,
    createdAt: row.created_at.toISOString(),
  };
}

function contactView(row: {
  id: string; name: string; title: string | null; phone: string | null; email: string | null;
  is_primary: boolean; archived_at: Date | null; version: number;
}) {
  return {
    id: row.id, name: row.name, title: row.title, phone: row.phone, email: row.email,
    isPrimary: row.is_primary, archived: row.archived_at !== null, version: row.version,
  };
}

function locationView(row: {
  id: string; label: string; address: string; lat: string | null; lng: string | null;
  is_primary: boolean; archived_at: Date | null; version: number;
}) {
  return {
    id: row.id, label: row.label, address: row.address, lat: num(row.lat), lng: num(row.lng),
    isPrimary: row.is_primary, archived: row.archived_at !== null, version: row.version,
  };
}
