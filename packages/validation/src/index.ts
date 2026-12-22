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

export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const EXCEPTIONS = ['no_show', 'on_hold', 'revisit'] as const;
export type ExceptionKind = (typeof EXCEPTIONS)[number];
export const LEAD_STATUSES = ['new', 'called', 'follow_up', 'converted', 'lost'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
/** Statuses a person may set directly. "converted" happens only through conversion. */
export const SETTABLE_STATUSES = ['new', 'called', 'follow_up', 'lost'] as const;
export const LOGGABLE_ACTIVITIES = ['called', 'email_sent', 'message_sent', 'note_added'] as const;
export const STATUS_CATEGORIES = [
  'pending', 'accepted', 'en_route', 'on_site', 'in_progress', 'done', 'cancelled',
] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];
export const FIELD_TYPES = ['photo', 'checkbox', 'number', 'text', 'signature', 'select'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export const REQUIRED_FIELDS = [
  'form_complete', 'assignment', 'schedule', 'signature', 'description',
] as const;
export type RequiredField = (typeof REQUIRED_FIELDS)[number];
export const TRANSITION_PERMISSIONS = ['job.transition', 'job.edit', 'job.assign', 'job.reopen'] as const;
export type TransitionPermission = (typeof TRANSITION_PERMISSIONS)[number];
export type ExtraWorkStatus = 'pending' | 'approved' | 'rejected';

export const PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;
export const JOB_SORTS = ['createdAt', 'startsAt', 'number', 'priority'] as const;
export const CUSTOMER_SORTS = ['createdAt', 'name'] as const;
export const LEAD_SORTS = ['createdAt', 'name', 'nextFollowUpAt', 'status'] as const;
export const ASSET_SORTS = ['createdAt', 'name', 'code', 'installedOn'] as const;
export const SORT_ORDERS = ['asc', 'desc'] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];
