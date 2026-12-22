/**
 * What "assigned" means (RBAC matrix, scope asg). RLS separates tenants only, so every list
 * and lookup for an assigned-scope caller filters through these.
 */
import type { Permission } from '@core-field/shared-types';
import type { Tx } from '../database/database.js';
import { forbidden } from '../errors.js';
import type { Principal } from './principal.js';

/** Null when the caller may see everything, otherwise the user whose assignments limit them. */
export function limitedTo(staff: Principal, permission: Permission): string | null {
  const scope = staff.permissions[permission];
  if (!scope) throw forbidden();
  return scope === 'all' ? null : staff.userId;
}

/** Jobs the user is currently assigned to. Unassigning ends the access. */
export function assignedJobIds(tx: Tx, userId: string) {
  return tx
    .selectFrom('job_assignments')
    .select('job_assignments.job_id')
    .where('job_assignments.user_id', '=', userId)
    .where('job_assignments.active', '=', true);
}

/** Customers reached through an assigned job that is not finished or cancelled. */
export function assignedCustomerIds(tx: Tx, userId: string) {
  return tx
    .selectFrom('jobs')
    .innerJoin('workflow_statuses', 'workflow_statuses.id', 'jobs.status_id')
    .select('jobs.customer_id')
    .where('workflow_statuses.category', 'not in', ['done', 'cancelled'])
    .where('jobs.id', 'in', assignedJobIds(tx, userId));
}
