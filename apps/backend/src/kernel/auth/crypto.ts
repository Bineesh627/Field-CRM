import { createHash, randomBytes } from 'node:crypto';
import argon2 from 'argon2';

/** OWASP baseline for Argon2id. */
const OPTIONS = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, OPTIONS);
}

let dummy: Promise<string> | undefined;

/** Verifies against a dummy hash when there is none, so timing does not reveal accounts. */
export async function verifyPassword(hash: string | null | undefined, password: string): Promise<boolean> {
  dummy ??= hashPassword(randomToken());
  const matches = await argon2.verify(hash ?? (await dummy), password);
  return matches && Boolean(hash);
}

export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}
