import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PERMISSIONS, resolvePermissions, ROLE_PERMISSIONS, STAFF_ROLES } from '@core-field/shared-types';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('.', import.meta.url));

/** Which modules each module may import. kernel imports no module (ADR-010). */
const ALLOWED: Record<string, string[]> = {
  audit: [],
  notifications: [],
  health: [],
  users: ['audit'],
  auth: ['audit', 'users'],
  tenants: ['audit', 'notifications'],
  workflows: ['audit'],
  customers: ['audit'],
  assets: ['audit', 'customers'],
  workforce: ['audit', 'users'],
  inventory: ['audit'],
  sla: ['audit'],
  contracts: ['audit', 'customers', 'assets'],
  billing: ['audit', 'customers'],
  reports: ['audit'],
  jobs: ['audit', 'customers', 'assets', 'users', 'workflows', 'workforce', 'contracts', 'inventory', 'sla'],
  crm: ['audit', 'users', 'customers', 'jobs'],
  imports: ['audit', 'customers', 'crm'],
  dashboard: [],
  devices: ['audit'],
  sync: ['audit', 'jobs', 'workflows'],
  portal: ['audit', 'jobs', 'billing'],
  whatsapp: ['audit', 'customers', 'portal'],
  privacy: ['audit', 'customers'],
  ai: ['audit', 'crm', 'customers', 'sla', 'whatsapp'],
};

describe('module boundaries', () => {
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
    (f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'),
  );

  it('keep the dependency map', () => {
    const violations: string[] = [];
    for (const file of files) {
      const parts = relative(root, join(root, file)).split(sep);
      const owner = parts[0] === 'modules' ? parts[1]! : parts[0]!;
      const source = readFileSync(join(root, file), 'utf8');
      for (const [, target] of source.matchAll(/from '(\.[^']+)'/g)) {
        const resolved = relative(root, join(root, file, '..', target!)).split(sep);
        if (resolved[0] !== 'modules' || resolved[1] === owner) continue;
        const composition = ['app.module.ts', 'worker.ts'].includes(parts[0]!) || parts[0] === 'worker';
        if (composition) continue;
        if (owner === 'kernel' || !ALLOWED[owner]?.includes(resolved[1]!)) {
          violations.push(`${file} imports ${resolved.join('/')}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});

/** The approved documents are the source; the code must not drift from them. */
describe('RBAC matrix document', () => {
  const doc = readFileSync(new URL('../../../docs/RBAC_MATRIX.md', import.meta.url), 'utf8');
  const section = (from: string, to: string) => doc.slice(doc.indexOf(from), doc.indexOf(to));
  const cells = (line: string) => line.split('|').slice(1, -1).map((c) => c.trim());

  it('section 3 equals the code catalogue', () => {
    const expected: string[] = [];
    const catalogue = section('## 3. Permission catalogue', '### Areas added by Revision 4');
    for (const line of catalogue.split('\n').filter((l) => l.startsWith('| `'))) {
      const [names, ...values] = cells(line);
      for (const [, permission] of names!.matchAll(/`([^`]+)`/g)) {
        values.forEach((value, i) => {
          const scope = ({ all: 'all', asg: 'assigned', own: 'own' } as Record<string, string>)[value];
          if (scope) expected.push(`${STAFF_ROLES[i]} ${permission} ${scope}`);
          else expect(['-', '?'], `${permission}: "${value}"`).toContain(value);
        });
      }
    }
    expect(ROLE_PERMISSIONS.map((p) => `${p.role} ${p.permission} ${p.scope}`).sort()).toEqual(expected.sort());
  });

  it('section 2: a role marked "-" for an area has no permission in it', () => {
    const areas: Record<string, RegExp> = {
      'Settings, templates, role labels': /^(settings|template|role_label)\./,
      'Users and roles': /^user\./,
      Leads: /^lead\./,
      'Customers and assets': /^(customer|asset)\./,
      Jobs: /^job\.(view|create|edit)$/,
      'Assignment and dispatch': /^job\.assign$/,
      'Job execution': /^execution\./,
      'Extra work': /^extra_work\./,
      Exceptions: /^exception\./,
      Quotations: /^quotation\./,
      Contracts: /^contract\./,
      'Invoices and payments': /^(invoice|payment)\./,
      'Inventory and procurement': /^(inventory|purchase_order)\./,
      Messages: /^message\./,
      'AI suggestions': /^ai\./,
      'Audit log': /^audit\./,
    };
    const grid = section('## 2. Approved matrix', '| Customer portal');
    let checked = 0;
    for (const line of grid.split('\n')) {
      const [area, ...values] = cells(line);
      const pattern = areas[area ?? ''];
      if (!pattern) continue;
      checked++;
      values.forEach((value, i) => {
        const held = ROLE_PERMISSIONS.filter((p) => p.role === STAFF_ROLES[i] && pattern.test(p.permission));
        if (value === '-') expect(held, `${STAFF_ROLES[i]} in ${area}`).toEqual([]);
        else expect(held.length, `${STAFF_ROLES[i]} in ${area}`).toBeGreaterThan(0);
      });
    }
    expect(checked).toBe(Object.keys(areas).length);
  });

  it('never gives the customer role anything, and unions multiple roles', () => {
    expect(ROLE_PERMISSIONS.map((p) => p.role)).not.toContain('customer');
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
    expect(resolvePermissions(['surveyor'])['customer.view']).toBe('assigned');
    expect(resolvePermissions(['surveyor', 'accounts'])['customer.view']).toBe('all');
  });
});
