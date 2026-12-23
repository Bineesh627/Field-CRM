import { STAFF_ROLES, type StaffRole } from './roles.js';

export const SCOPES = ['all', 'assigned', 'own'] as const;
export type Scope = (typeof SCOPES)[number];

type Cell = 'all' | 'asg' | 'own' | '-';
/** Cells in STAFF_ROLES order: TA SV DP SS FW SR AC SK */
type Row = readonly [Cell, Cell, Cell, Cell, Cell, Cell, Cell, Cell];

/**
 * docs/RBAC_MATRIX.md section 3. Cells marked "?" there are denied here.
 * The Revision 4 areas that still need approval are deliberately absent.
 * A test compares this table with the document and with the database seed.
 */
const MATRIX = {
  'settings.manage': ['all', '-', '-', '-', '-', '-', '-', '-'],
  'template.manage': ['all', '-', '-', '-', '-', '-', '-', '-'],
  'role_label.manage': ['all', '-', '-', '-', '-', '-', '-', '-'],
  'user.view': ['all', 'all', 'all', '-', '-', '-', '-', '-'],
  'user.manage': ['all', '-', '-', '-', '-', '-', '-', '-'],
  'device.revoke': ['all', '-', '-', '-', '-', '-', '-', '-'],
  'audit.view': ['all', 'all', '-', '-', '-', '-', '-', '-'],

  'lead.view': ['all', 'all', 'all', 'all', '-', '-', '-', '-'],
  'lead.edit': ['all', '-', '-', 'all', '-', '-', '-', '-'],
  'lead.convert': ['all', '-', '-', 'all', '-', '-', '-', '-'],
  'customer.view': ['all', 'all', 'all', 'all', 'asg', 'asg', 'all', '-'],
  'asset.view': ['all', 'all', 'all', 'all', 'asg', 'asg', 'all', '-'],
  'customer.edit': ['all', '-', 'all', 'all', '-', 'asg', '-', '-'],
  'asset.edit': ['all', '-', 'all', 'all', '-', 'asg', '-', '-'],
  'customer.archive': ['all', '-', '-', '-', '-', '-', '-', '-'],
  'customer.erase': ['all', '-', '-', '-', '-', '-', '-', '-'],
  'asset.archive': ['all', '-', '-', '-', '-', '-', '-', '-'],
  'job.view': ['all', 'all', 'all', 'all', 'asg', 'asg', 'all', 'all'],
  'job.create': ['all', 'all', 'all', 'all', '-', '-', '-', '-'],
  'job.edit': ['all', 'all', 'all', '-', '-', '-', '-', '-'],
  'job.assign': ['all', 'all', 'all', '-', '-', '-', '-', '-'],
  'job.transition': ['all', '-', '-', '-', 'asg', 'asg', '-', '-'],
  'job.reopen': ['all', '-', '-', '-', '-', '-', '-', '-'],
  'schedule.manage': ['all', 'all', 'all', '-', '-', '-', '-', '-'],
  'schedule.view': ['all', 'all', 'all', '-', 'own', 'own', '-', '-'],
  'staff.leave.request': ['all', 'own', 'own', 'own', 'own', 'own', 'own', 'own'],
  'staff.leave.approve': ['all', 'all', '-', '-', '-', '-', '-', '-'],
  'staff.attendance.record': ['all', 'own', 'own', 'own', 'own', 'own', 'own', 'own'],
  'staff.attendance.manage': ['all', 'all', '-', '-', '-', '-', '-', '-'],
  'execution.view': ['all', 'all', 'all', '-', 'asg', 'asg', 'all', '-'],
  'execution.edit': ['all', '-', '-', '-', 'asg', 'asg', '-', '-'],
  'extra_work.view': ['all', 'all', 'all', 'all', 'asg', 'asg', 'all', '-'],
  'extra_work.request': ['all', '-', '-', '-', 'asg', 'asg', '-', '-'],
  'extra_work.approve': ['all', 'all', '-', '-', '-', '-', '-', '-'],
  'exception.view': ['all', 'all', 'all', '-', 'asg', 'asg', '-', '-'],
  'exception.raise': ['all', '-', 'all', '-', 'asg', 'asg', '-', '-'],
  'exception.approve': ['all', 'all', '-', '-', '-', '-', '-', '-'],
  'sync.review': ['all', 'all', '-', '-', '-', '-', '-', '-'],
  'portal.manage': ['all', 'all', '-', '-', '-', '-', '-', '-'],

  'quotation.view': ['all', 'all', 'all', 'all', '-', 'own', 'all', '-'],
  'quotation.edit': ['all', '-', '-', 'all', '-', '-', '-', '-'],
  'quotation.draft': ['all', '-', '-', 'all', '-', 'own', '-', '-'],
  'quotation.approve': ['all', 'all', '-', '-', '-', '-', '-', '-'],
  'contract.view': ['all', 'all', 'all', 'all', '-', '-', 'all', '-'],
  'contract.edit': ['all', '-', '-', 'all', '-', '-', '-', '-'],
  'invoice.view': ['all', 'all', '-', '-', '-', '-', 'all', '-'],
  'invoice.edit': ['all', '-', '-', '-', '-', '-', 'all', '-'],
  'invoice.issue': ['all', '-', '-', '-', '-', '-', 'all', '-'],
  'invoice.void': ['all', '-', '-', '-', '-', '-', '-', '-'],
  'payment.record': ['all', '-', '-', '-', '-', '-', 'all', '-'],
  'payment.refund': ['all', '-', '-', '-', '-', '-', '-', '-'],
  'sla.manage': ['all', '-', '-', '-', '-', '-', '-', '-'],
  'sla.view': ['all', 'all', 'all', '-', '-', '-', '-', '-'],
  'inventory.view': ['all', 'all', 'all', '-', 'own', '-', 'all', 'all'],
  'inventory.edit': ['all', '-', '-', '-', '-', '-', '-', 'all'],
  'purchase_order.manage': ['all', '-', '-', '-', '-', '-', '-', 'all'],
  'inventory.use': ['all', '-', '-', '-', 'own', '-', '-', 'all'],
  'inventory.return': ['all', '-', '-', '-', 'own', '-', '-', 'all'],
  'inventory.reserve': ['all', '-', '-', '-', '-', '-', '-', 'all'],
  'inventory.adjust': ['all', '-', '-', '-', '-', '-', '-', '-'],
  'message.view': ['all', 'all', 'all', 'all', '-', '-', '-', '-'],
  'message.send': ['all', '-', 'all', 'all', '-', '-', '-', '-'],
  'message.billing': ['all', '-', '-', '-', '-', '-', 'all', '-'],
  'ai.review': ['all', 'all', '-', '-', '-', '-', '-', '-'],
  'ai.review.dispatch': ['all', 'all', 'all', '-', '-', '-', '-', '-'],
  'ai.review.leads': ['all', 'all', '-', 'all', '-', '-', '-', '-'],
  'report.view.operations': ['all', 'all', 'all', '-', '-', '-', '-', '-'],
  'report.view.sales': ['all', 'all', '-', 'all', '-', '-', '-', '-'],
  'report.view.finance': ['all', 'all', '-', '-', '-', '-', 'all', '-'],
  'report.view.stock': ['all', 'all', '-', '-', '-', '-', '-', 'all'],
  'report.view.personal': ['all', 'all', '-', '-', 'own', 'own', '-', '-'],
  'report.export': ['all', '-', '-', '-', '-', '-', '-', '-'],
} as const satisfies Record<string, Row>;

export type Permission = keyof typeof MATRIX;
export const PERMISSIONS = Object.keys(MATRIX) as Permission[];
export type PermissionScopes = Partial<Record<Permission, Scope>>;

export interface RolePermission {
  role: StaffRole;
  permission: Permission;
  scope: Scope;
}

export const ROLE_PERMISSIONS: readonly RolePermission[] = PERMISSIONS.flatMap((permission) =>
  STAFF_ROLES.flatMap((role, index) => {
    const cell: Cell = MATRIX[permission][index] ?? '-';
    if (cell === '-') return [];
    return [{ role, permission, scope: cell === 'asg' ? ('assigned' as const) : cell }];
  }),
);

/** Union of the roles' permissions, keeping the widest scope for each. */
export function resolvePermissions(roles: readonly StaffRole[]): PermissionScopes {
  const rank: Record<Scope, number> = { own: 0, assigned: 1, all: 2 };
  const result: PermissionScopes = {};
  for (const entry of ROLE_PERMISSIONS) {
    if (!roles.includes(entry.role)) continue;
    const current = result[entry.permission];
    if (current === undefined || rank[entry.scope] > rank[current]) {
      result[entry.permission] = entry.scope;
    }
  }
  return result;
}
