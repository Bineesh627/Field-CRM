/**
 * A phone: the field app's real storage and sync engine, talking to the real API over HTTP
 * with a browser's cookie rules. The network between them can be made to fail.
 */
import 'fake-indexeddb/auto';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Me } from '@core-field/shared-types';
import { Api, type Fetch } from '../../../frontend/field-pwa/src/engine/api.js';
import { Capture } from '../../../frontend/field-pwa/src/engine/capture.js';
import { type JobView, viewJob } from '../../../frontend/field-pwa/src/engine/rules.js';
import { accountName, Store } from '../../../frontend/field-pwa/src/engine/store.js';
import { type Outcome, SyncEngine } from '../../../frontend/field-pwa/src/engine/sync.js';
import { PASSWORD, type TestApp, type TestTenant } from '../support/harness.js';

export type Fault =
  /** Never reaches the server. */
  | 'lost-request'
  /** The server acts, and the phone never hears about it. */
  | 'lost-answer'
  /** The bytes arrive changed. */
  | 'corrupt'
  /** A hotel login page answers instead. */
  | 'portal'
  | 'unavailable';

export interface Sent {
  method: string;
  path: string;
  key: string | null;
  status: number | null;
}

export class Phone {
  readonly jar = new Map<string, string>();
  readonly log: Sent[] = [];
  online = true;
  /** Added to the phone's clock. */
  skew = 0;
  fault: (method: string, path: string) => Fault | undefined = () => undefined;
  store!: Store;
  api!: Api;
  capture!: Capture;
  engine!: SyncEngine;
  private readonly port: number;

  constructor(t: TestApp, private readonly tenant: TestTenant) {
    this.port = (t.app.getHttpServer().address() as AddressInfo).port;
  }

  readonly now = () => Date.now() + this.skew;

  private readonly fetch: Fetch = async (path, init) => {
    const method = init.method!;
    const headers = init.headers as Record<string, string>;
    const entry: Sent = { method, path, key: headers['idempotency-key'] ?? null, status: null };
    this.log.push(entry);
    const fault = this.online ? this.fault(method, path) : 'lost-request';
    if (fault === 'lost-request') throw new TypeError('Failed to fetch');
    if (fault === 'portal') return new Response('<html>Welcome to the hotel</html>', { status: 200 });
    if (fault === 'unavailable') return new Response('<html>502</html>', { status: 502 });
    const body = init.body === undefined ? undefined
      : typeof init.body === 'string' ? Buffer.from(init.body) : Buffer.from(init.body as ArrayBuffer);
    if (fault === 'corrupt' && body) body[body.length - 1]! ^= 0xff;
    const response = await new Promise<Response>((resolve, reject) => {
      const call = httpRequest({
        port: this.port, method, path,
        headers: {
          ...headers, Host: this.tenant.host, Cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '),
          ...(body ? { 'Content-Length': body.length } : {}),
        },
      }, (answer) => {
        const chunks: Buffer[] = [];
        answer.on('data', (chunk: Buffer) => chunks.push(chunk));
        answer.on('end', () => {
          if (fault !== 'lost-answer') this.keep(answer.headers['set-cookie'] ?? []);
          const status = answer.statusCode!;
          resolve(new Response(status === 204 ? null : Buffer.concat(chunks), { status }));
        });
      });
      call.on('error', reject);
      call.end(body);
    });
    entry.status = response.status;
    if (fault === 'lost-answer') throw new TypeError('Failed to fetch');
    return response;
  };

  private keep(lines: string[]): void {
    for (const line of lines) {
      const [name, value] = line.split(';')[0]!.split('=') as [string, string];
      if (value) this.jar.set(name, value);
      else this.jar.delete(name);
    }
  }

  /** Signs in and fetches the first snapshot, as the login screen does. */
  async signIn(email: string): Promise<Outcome> {
    this.api = new Api(this.fetch);
    const claims = await this.api.signIn(email, PASSWORD);
    const me = await this.api.call<Me>('GET', '/api/v1/me');
    this.store?.close();
    await this.open(claims);
    await this.store.write({
      meta: { session: 'ok' },
      profile: {
        tenantId: claims.tenantId, userId: claims.userId, name: me.user.name, company: me.tenant.name,
        timezone: me.tenant.timezone, currency: me.tenant.currency, currencyDecimals: me.tenant.currencyDecimals,
        permissions: me.permissions,
      },
    });
    return this.engine.run();
  }

  private async open(account: { tenantId: string; userId: string }): Promise<void> {
    const { tenantId, userId } = account;
    this.store = await Store.open({ name: accountName(tenantId, userId), tenantId, userId });
    this.capture = new Capture(this.store, this.now);
    this.engine = new SyncEngine(this.store, this.api, { now: this.now, device: { label: 'Test phone', platform: 'test' } });
  }

  /** The app is killed and opened again: memory is gone, storage and cookies stay. */
  async restart(): Promise<void> {
    const { account } = this.store;
    this.store.close();
    this.api = new Api(this.fetch);
    await this.open(account);
  }

  sync = () => this.engine.run({ force: true });

  async view(jobId: string): Promise<JobView> {
    const [job, ops, catalog] = await Promise.all([this.store.job(jobId), this.store.ops(jobId), this.store.catalog()]);
    if (!job) throw new Error(`job ${jobId} is not on the phone`);
    return viewJob(job, ops, catalog);
  }

  async moveTo(jobId: string, category: string): Promise<void> {
    const { workflow } = await this.view(jobId);
    await this.capture.move(jobId, workflow!.statuses.find((s) => s.category === category)!.id);
  }

  async waiting(): Promise<number> {
    return (await this.store.ops()).length + (await this.store.holds()).length;
  }

  sentTo = (method: string, part: string) => this.log.filter((x) => x.method === method && x.path.includes(part));
}

/** Distinct small files the server recognises as JPEG and PNG. */
export const picture = (n: number, type: 'jpeg' | 'png' = 'jpeg'): ArrayBuffer => {
  const head = type === 'jpeg' ? [0xff, 0xd8, 0xff, 0xe0] : [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return new Uint8Array([...head, n & 0xff, (n >> 8) & 0xff, 7, 7]).buffer;
};
