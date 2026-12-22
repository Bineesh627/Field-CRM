import { DEFAULT_ROLE_LABELS, LABEL_ROLES, type RoleLabel } from '@core-field/shared-types';
import type { Tx } from '../../kernel/database/database.js';

/** Tenant labels, falling back to the platform default. Labels are for display only. */
export async function roleLabels(tx: Tx): Promise<RoleLabel[]> {
  const rows = await tx
    .selectFrom('tenant_role_labels')
    .select(['role', 'label'])
    .where('locale', '=', 'en')
    .execute();
  const custom = new Map(rows.map((row) => [row.role, row.label]));
  return LABEL_ROLES.map((role) => ({
    role,
    label: custom.get(role) ?? DEFAULT_ROLE_LABELS[role],
    isDefault: !custom.has(role),
  }));
}
