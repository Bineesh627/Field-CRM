import { Injectable } from '@nestjs/common';
import { IDEMPOTENCY_HEADER } from '@core-field/validation';
import type { Response } from 'express';
import type { AppRequest } from './request.js';
import { Database, type Tx } from './database/database.js';
import { AppError } from './errors.js';
import { sha256 } from './auth/crypto.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** JSON with sorted keys, so the same request always hashes the same way. */
export function canonicalJson(value: unknown): string {
  // Bytes count as one value. Listing them one by one would exhaust the memory.
  if (Buffer.isBuffer(value)) return JSON.stringify(`sha256:${sha256(value)}`);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export interface IdempotentRequest {
  tenantId: string;
  principalId: string;
  /** Staff when left out. */
  principalType?: 'staff' | 'customer';
  key: string | undefined;
  method: string;
  path: string;
  body: unknown;
}

export interface IdempotentResult<T> {
  status: number;
  body: T;
  replayed: boolean;
}

@Injectable()
export class Idempotency {
  constructor(private readonly db: Database) {}

  /** The usual controller case: the key, caller and body come from the request. */
  async respond<T>(
    request: AppRequest,
    response: Response,
    status: number,
    work: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    const staff = request.staff!;
    const header = request.headers[IDEMPOTENCY_HEADER];
    const result = await this.run(
      {
        tenantId: staff.tenantId,
        principalId: staff.userId,
        key: typeof header === 'string' ? header : undefined,
        method: request.method,
        // The concrete path, so the same key and body on another record is a different request.
        path: request.path,
        body: request.body,
      },
      async (tx) => ({ status, body: await work(tx) }),
    );
    if (result.replayed) response.setHeader('Idempotent-Replay', 'true');
    response.status(result.status);
    return result.body;
  }

  /**
   * Stores the key in the same transaction as the change. A concurrent duplicate waits on the
   * unique key, then receives the stored response. A rolled-back request stores nothing.
   */
  async run<T>(
    request: IdempotentRequest,
    work: (tx: Tx) => Promise<{ status: number; body: T }>,
  ): Promise<IdempotentResult<T>> {
    const { tenantId, principalId, key } = request;
    if (!key || !UUID.test(key)) {
      throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (a UUID).');
    }
    const hash = sha256(
      canonicalJson({ method: request.method, path: request.path, body: request.body }),
    );

    // A customer's write also runs under the customer boundary.
    const transaction = <R>(work: (tx: Tx) => Promise<R>) =>
      request.principalType === 'customer'
        ? this.db.withCustomer(tenantId, principalId, work)
        : this.db.withTenant(tenantId, work);
    return transaction(async (tx) => {
      const claimed = await tx
        .insertInto('idempotency_keys')
        .values({
          tenant_id: tenantId,
          principal_id: principalId,
          ...(request.principalType ? { principal_type: request.principalType } : {}),
          key,
          request_hash: hash,
          response_status: null,
          response_body: null,
        })
        .onConflict((oc) => oc.columns(['tenant_id', 'principal_id', 'key']).doNothing())
        .returning('key')
        .executeTakeFirst();

      if (!claimed) {
        const stored = await tx
          .selectFrom('idempotency_keys')
          .select(['request_hash', 'response_status', 'response_body'])
          .where('principal_id', '=', principalId)
          .where('key', '=', key)
          .executeTakeFirstOrThrow();
        if (stored.request_hash !== hash) {
          throw new AppError(
            422,
            'IDEMPOTENCY_KEY_MISMATCH',
            'This Idempotency-Key was already used for a different request.',
          );
        }
        return { status: stored.response_status!, body: stored.response_body as T, replayed: true };
      }

      const result = await work(tx);
      await tx
        .updateTable('idempotency_keys')
        .set({ response_status: result.status, response_body: JSON.stringify(result.body) })
        .where('principal_id', '=', principalId)
        .where('key', '=', key)
        .execute();
      return { ...result, replayed: false };
    });
  }
}
