import {
  FIELD_TYPES, type FieldType, REQUIRED_FIELDS, STATUS_CATEGORIES, type StatusCategory,
  TRANSITION_PERMISSIONS,
} from '@core-field/validation';

export {
  FIELD_TYPES, type FieldType, REQUIRED_FIELDS, STATUS_CATEGORIES, type StatusCategory,
  TRANSITION_PERMISSIONS,
};
export type { FormField } from '@core-field/shared-types';

/** A job in one of these categories is over until someone reopens it. */
export const FINISHED: ReadonlySet<string> = new Set<StatusCategory>(['done', 'cancelled']);
