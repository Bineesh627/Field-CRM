/** Rules shared by the API and the web app. The API is always the authority. */

export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;

export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'account', 'accounts', 'admin', 'administrator', 'api', 'app', 'apps', 'assets', 'auth',
  'billing', 'blog', 'cdn', 'corefield', 'dashboard', 'demo', 'dev', 'docs', 'email', 'files',
  'ftp', 'health', 'help', 'internal', 'login', 'mail', 'portal', 'public', 'root', 'secure',
  'signup', 'smtp', 'staging', 'static', 'status', 'support', 'system', 'test', 'webhooks', 'www',
]);

export function isValidSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug) && !slug.includes('--') && !RESERVED_SLUGS.has(slug);
}

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export const CSRF_HEADER = 'x-corefield-csrf';
export const IDEMPOTENCY_HEADER = 'idempotency-key';

export const ALLOWED_UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_CSV_BYTES = 2 * 1024 * 1024;
export const MAX_CSV_ROWS = 2000;
