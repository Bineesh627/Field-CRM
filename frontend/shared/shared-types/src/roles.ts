/** Role keys never change and are the only thing code checks. */
export const STAFF_ROLES = [
  'tenant_admin',
  'supervisor',
  'dispatcher',
  'sales_support',
  'field_worker',
  'surveyor',
  'accounts',
  'storekeeper',
] as const;

export type StaffRole = (typeof STAFF_ROLES)[number];

/** `customer` can carry a display label but can never be granted to a user. */
export const LABEL_ROLES = [...STAFF_ROLES, 'customer'] as const;
export type LabelRole = (typeof LABEL_ROLES)[number];

export const DEFAULT_ROLE_LABELS: Record<LabelRole, string> = {
  tenant_admin: 'Administrator',
  supervisor: 'Supervisor',
  dispatcher: 'Dispatcher',
  sales_support: 'Sales & Support',
  field_worker: 'Field Worker',
  surveyor: 'Surveyor',
  accounts: 'Accounts',
  storekeeper: 'Store Keeper',
  customer: 'Customer',
};
