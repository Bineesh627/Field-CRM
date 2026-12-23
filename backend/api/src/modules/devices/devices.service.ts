import { Injectable } from '@nestjs/common';
import type { Device, Page } from '@core-field/shared-types';
import { randomToken, sha256 } from '../../kernel/auth/crypto.js';
import { type Cookies, deviceRevoked, presentedDevice } from '../../kernel/auth/devices.js';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, notFound, unauthenticated } from '../../kernel/errors.js';
import { pageBounds, toPage } from '../../kernel/paging.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type { DeviceQuery, RegisterDeviceDto } from './dto.js';

export interface Registration {
  device: Device;
  /** Set only when the browser needs a new credential. */
  credential: string | null;
}

@Injectable()
export class DevicesService {
  constructor(private readonly audit: AuditService) {}

  /**
   * Ties the session to this browser's device. Safe to repeat: when the answer to the first
   * call was lost, the same device gets a fresh credential instead of a twin.
   */
  async register(
    tx: Tx, staff: Principal, dto: RegisterDeviceDto, cookies: Cookies, meta: RequestMeta,
  ): Promise<Registration> {
    // Two calls from one session take turns.
    const session = await tx.selectFrom('sessions').select(['id', 'device_id'])
      .where('family_id', '=', staff.sessionFamilyId).where('revoked_at', 'is', null)
      .forUpdate().executeTakeFirst();
    if (!session) throw unauthenticated();

    const known = await presentedDevice(tx, staff.userId, cookies);
    if (known?.revoked_at) throw deviceRevoked();
    const described = {
      last_seen_at: new Date(),
      ...(dto.label ? { device_label: dto.label.trim() } : {}),
      ...(dto.platform ? { platform: dto.platform.trim() } : {}),
    };
    const reuse = known?.id ?? session.device_id;
    const credential = known ? null : randomToken();
    let id: string;
    if (reuse) {
      // A device revoked a moment ago stays revoked.
      const updated = await tx.updateTable('user_devices')
        .set({ ...described, ...(credential ? { device_key_hash: sha256(credential) } : {}) })
        .where('id', '=', reuse).where('user_id', '=', staff.userId).where('revoked_at', 'is', null)
        .returning('id').executeTakeFirst();
      if (!updated) throw deviceRevoked();
      id = updated.id;
    } else {
      const created = await tx.insertInto('user_devices')
        .values({
          tenant_id: staff.tenantId,
          user_id: staff.userId,
          device_key_hash: sha256(credential!),
          device_label: dto.label?.trim() ?? null,
          platform: dto.platform?.trim() ?? null,
          last_seen_at: new Date(),
          revoked_at: null,
          revoked_by: null,
        })
        .returning('id').executeTakeFirstOrThrow();
      id = created.id;
      await this.audit.byStaff(tx, staff, 'device.registered', 'device', id, meta);
    }
    if (session.device_id !== id) {
      await tx.updateTable('sessions').set({ device_id: id }).where('id', '=', session.id).execute();
    }
    return { device: await this.get(tx, id), credential };
  }

  async list(tx: Tx, query: DeviceQuery): Promise<Page<Device>> {
    const { offset, fetch } = pageBounds(query);
    let select = devices(tx).orderBy('user_devices.registered_at', 'desc').orderBy('user_devices.id')
      .offset(offset).limit(fetch);
    if (query.userId) select = select.where('user_devices.user_id', '=', query.userId);
    return toPage((await select.execute()).map(view), query);
  }

  /** Ends the device and every session on it. Work already accepted from it stays. */
  async revoke(tx: Tx, staff: Principal, id: string, meta: RequestMeta): Promise<Device> {
    const current = await tx.selectFrom('user_devices').select('revoked_at').where('id', '=', id)
      .forUpdate().executeTakeFirst();
    if (!current) throw notFound();
    if (current.revoked_at) throw new AppError(409, 'ALREADY_REVOKED', 'This device is already revoked.');
    await tx.updateTable('user_devices').set({ revoked_at: new Date(), revoked_by: staff.userId })
      .where('id', '=', id).execute();
    await tx.updateTable('sessions').set({ revoked_at: new Date(), revoked_reason: 'device_revoked' })
      .where('device_id', '=', id).where('revoked_at', 'is', null).execute();
    await this.audit.byStaff(tx, staff, 'device.revoked', 'device', id, meta);
    return this.get(tx, id);
  }

  private async get(tx: Tx, id: string): Promise<Device> {
    return view(await devices(tx).where('user_devices.id', '=', id).executeTakeFirstOrThrow());
  }
}

const devices = (tx: Tx) =>
  tx.selectFrom('user_devices').innerJoin('users', 'users.id', 'user_devices.user_id')
    .select([
      'user_devices.id', 'user_devices.user_id', 'users.name', 'device_label', 'platform',
      'registered_at', 'last_seen_at', 'revoked_at',
    ]);

function view(row: {
  id: string; user_id: string; name: string; device_label: string | null; platform: string | null;
  registered_at: Date; last_seen_at: Date | null; revoked_at: Date | null;
}): Device {
  return {
    id: row.id, userId: row.user_id, userName: row.name, label: row.device_label, platform: row.platform,
    registeredAt: row.registered_at.toISOString(), lastSeenAt: row.last_seen_at?.toISOString() ?? null,
    revokedAt: row.revoked_at?.toISOString() ?? null,
  };
}
