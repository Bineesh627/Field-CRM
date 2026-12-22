/**
 * Field devices. The credential is a random secret in an HttpOnly cookie, so page scripts never
 * hold it, and only its hash is stored. A device ID on its own proves nothing (SEC-39).
 */
import type { Tx } from '../database/database.js';
import { AppError } from '../errors.js';
import { sha256 } from './crypto.js';

/** One cookie per person, because a phone can be shared and each device belongs to one user. */
export const deviceCookie = (userId: string) => `cf_device_${userId.replaceAll('-', '')}`;

export const deviceRevoked = () =>
  new AppError(401, 'DEVICE_REVOKED', 'This device can no longer be used. Ask your administrator.');
export const accountDisabled = () =>
  new AppError(401, 'ACCOUNT_DISABLED', 'This account can no longer be used. Ask your administrator.');

export type Cookies = Record<string, string> | undefined;

/** The device the browser proves it is, whether or not it was revoked. */
export async function presentedDevice(tx: Tx, userId: string, cookies: Cookies) {
  const key = cookies?.[deviceCookie(userId)];
  if (!key) return null;
  const device = await tx
    .selectFrom('user_devices')
    .select(['id', 'revoked_at'])
    .where('user_id', '=', userId)
    .where('device_key_hash', '=', sha256(key))
    .executeTakeFirst();
  return device ?? null;
}

/** Why a session ended, for the cases the person has to be told about. */
export async function sessionEnd(tx: Tx, familyId: string): Promise<AppError | null> {
  const ended = await tx
    .selectFrom('sessions')
    .select('revoked_reason')
    .where('family_id', '=', familyId)
    .where('revoked_reason', 'in', ['device_revoked', 'deactivated'])
    .limit(1)
    .executeTakeFirst();
  if (!ended) return null;
  return ended.revoked_reason === 'device_revoked' ? deviceRevoked() : accountDisabled();
}
