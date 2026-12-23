import type { Tx } from '../database/database.js';
import { randomToken, sha256 } from './crypto.js';

export type AuthTokenKind = 'password_reset' | 'invitation';

export const AUTH_TOKEN_TTL_HOURS: Record<AuthTokenKind, number> = {
  password_reset: 1,
  invitation: 72,
};

/** Returns the raw token once. Only its hash is stored, and older unused tokens stop working. */
export async function issueAuthToken(
  tx: Tx,
  tenantId: string,
  userId: string,
  kind: AuthTokenKind,
): Promise<string> {
  await tx
    .updateTable('auth_tokens')
    .set({ used_at: new Date() })
    .where('user_id', '=', userId)
    .where('kind', '=', kind)
    .where('used_at', 'is', null)
    .execute();
  const token = randomToken();
  await tx
    .insertInto('auth_tokens')
    .values({
      tenant_id: tenantId,
      user_id: userId,
      kind,
      token_hash: sha256(token),
      expires_at: new Date(Date.now() + AUTH_TOKEN_TTL_HOURS[kind] * 3_600_000),
      used_at: null,
    })
    .execute();
  return token;
}

/** Marks the token used and returns its user, or null. A single statement, so it works once. */
export async function consumeAuthToken(
  tx: Tx,
  tenantId: string,
  token: string,
  kind: AuthTokenKind,
): Promise<string | null> {
  const row = await tx
    .updateTable('auth_tokens')
    .set({ used_at: new Date() })
    .where('tenant_id', '=', tenantId)
    .where('token_hash', '=', sha256(token))
    .where('kind', '=', kind)
    .where('used_at', 'is', null)
    .where('expires_at', '>', new Date())
    .returning('user_id')
    .executeTakeFirst();
  return row?.user_id ?? null;
}
