/** Encrypts credentials that companies enter, so a copy of the database does not hold them. */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { Config } from './config.js';
import { AppError } from './errors.js';

const PREFIX = 'v1.';

const keyOf = (config: Pick<Config, 'CREDENTIALS_KEY'>): Buffer => {
  if (!config.CREDENTIALS_KEY) throw new AppError(503, 'NOT_CONFIGURED', 'This installation cannot store credentials yet.');
  return createHash('sha256').update(config.CREDENTIALS_KEY).digest();
};

/** `purpose` ties the secret to its place: moved to another record, it no longer opens. */
export function seal(config: Pick<Config, 'CREDENTIALS_KEY'>, secret: string, purpose: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyOf(config), iv).setAAD(Buffer.from(purpose));
  const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

export function open(config: Pick<Config, 'CREDENTIALS_KEY'>, sealed: string, purpose: string): string {
  if (!sealed.startsWith(PREFIX)) throw new Error('unknown secret format');
  const bytes = Buffer.from(sealed.slice(PREFIX.length), 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', keyOf(config), bytes.subarray(0, 12))
    .setAAD(Buffer.from(purpose)).setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
}
