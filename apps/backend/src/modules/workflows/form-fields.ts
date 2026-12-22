export const FIELD_TYPES = ['photo', 'checkbox', 'number', 'text', 'signature', 'select'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface FormField {
  key: string;
  type: FieldType;
  label: string;
  required: boolean;
  options?: string[];
}

export const STATUS_CATEGORIES = [
  'pending', 'accepted', 'en_route', 'on_site', 'in_progress', 'done', 'cancelled',
] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

/** A job in one of these categories is over until someone reopens it. */
export const FINISHED: ReadonlySet<string> = new Set<StatusCategory>(['done', 'cancelled']);

export const REQUIRED_FIELDS = [
  'form_complete', 'assignment', 'schedule', 'signature', 'description',
] as const;

export const TRANSITION_PERMISSIONS = [
  'job.transition', 'job.edit', 'job.assign', 'job.reopen',
] as const;
