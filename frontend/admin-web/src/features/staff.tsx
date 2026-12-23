import { PERMISSIONS, ROLE_PERMISSIONS, STAFF_ROLES, type StaffRole, type UserSummary } from '@core-field/shared-types';
import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { commands, useRoleLabels, useUsers, useWrite } from '../api/resources.js';
import { useAuth, useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import {
  ActionForm, Badge, Button, Card, Checkbox, DataTable, Dialog, ErrorNote, Field, FilterBar, Loaded, Ltr,
  PageHeader, Pager, Select, Tabs,
} from '../ui/index.js';
import { useDebounced, useListState } from '../ui/list-state.js';
import { PAGE_SIZE } from '@core-field/validation';

export function StaffTabs() {
  const { t } = useI18n();
  const { can } = useSession();
  const { pathname } = useLocation();
  return <Tabs label={t('nav.staff')} tabs={[
    { to: '/staff', label: t('staff.title'), current: pathname === '/staff' },
    { to: '/staff/roles', label: t('staff.roles'), current: pathname === '/staff/roles' },
    ...(can('device.revoke') ? [{ to: '/staff/devices', label: t('device.title'), current: pathname === '/staff/devices' }] : []),
  ]} />;
}

function RolePicker({ value, onChange }: { value: StaffRole[]; onChange: (roles: StaffRole[]) => void }) {
  const { t } = useI18n();
  const { roleName } = useSession();
  return (
    <fieldset>
      <legend>{t('staff.roles')}</legend>
      {STAFF_ROLES.map((role) => (
        <Checkbox key={role} label={roleName(role)} checked={value.includes(role)}
          onChange={(e) => onChange(e.target.checked ? [...value, role] : value.filter((r) => r !== role))} />
      ))}
    </fieldset>
  );
}

export function StaffList() {
  const { t } = useI18n();
  const { can, roleName } = useSession();
  const users = useUsers(true);
  const write = useWrite(['users']);
  // The server returns the whole staff list, so search, sorting and paging happen here.
  const list = useListState({ sort: 'name', order: 'asc' });
  const term = useDebounced(list.get('q')).toLowerCase();
  const role = list.get('role');
  const [editing, setEditing] = useState<UserSummary | 'new' | null>(null);
  const manage = can('user.manage');

  return (
    <>
      <PageHeader title={t('nav.staff')} actions={manage && <Button onClick={() => setEditing('new')}>{t('staff.invite')}</Button>} />
      <StaffTabs />
      <Card>
        <FilterBar>
          <Field label={t('common.search')} type="search" value={list.get('q')} onChange={(e) => list.set({ q: e.target.value })} />
          <Select label={t('staff.roles')} value={role} placeholder={t('common.all')} onChange={(e) => list.set({ role: e.target.value })}
            options={STAFF_ROLES.map((r) => [r, roleName(r)])} />
        </FilterBar>
        <ErrorNote error={write.error} />
        <Loaded query={users}>
          {(all) => {
            const key = list.sorting.sort as 'name' | 'email';
            const rows = all
              .filter((u) => (!term || `${u.name} ${u.email}`.toLowerCase().includes(term)) && (!role || u.roles.includes(role as StaffRole)))
              .sort((a, b) => a[key].localeCompare(b[key]) * (list.sorting.order === 'asc' ? 1 : -1));
            const start = (list.page - 1) * PAGE_SIZE;
            return (
              <>
                <DataTable<UserSummary>
                  caption={t('staff.title')}
                  rows={rows.slice(start, start + PAGE_SIZE)}
                  rowKey={(u) => u.id}
                  sorting={list.sorting}
                  empty={term || role ? t('state.noMatches') : undefined}
                  columns={[
                    { header: t('common.name'), sort: 'name', cell: (u) => <bdi>{u.name}</bdi> },
                    { header: t('common.email'), sort: 'email', cell: (u) => <Ltr>{u.email}</Ltr> },
                    { header: t('staff.roles'), cell: (u) => u.roles.map(roleName).join('، ') },
                    { header: t('common.status'), cell: (u) => <Badge tone={!u.active ? 'danger' : u.invited ? 'pending' : 'ok'}>{t(!u.active ? 'staff.deactivated' : u.invited ? 'staff.invited' : 'common.active')}</Badge> },
                    manage && {
                      header: t('common.actions'),
                      cell: (u) => (
                        <div className="actions">
                          <Button variant="link" aria-label={`${t('common.edit')} ${u.name}`} onClick={() => setEditing(u)}>{t('common.edit')}</Button>
                          <Button variant="link" aria-label={`${t(u.active ? 'staff.deactivate' : 'staff.activate')} ${u.name}`} onClick={() => write.mutate(commands.setUserActive(u.id, !u.active))}>
                            {t(u.active ? 'staff.deactivate' : 'staff.activate')}
                          </Button>
                        </div>
                      ),
                    },
                  ]}
                />
                <Pager {...list.pager(rows.length > start + PAGE_SIZE ? 'more' : null)} />
              </>
            );
          }}
        </Loaded>
      </Card>
      {editing && <UserDialog user={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function UserDialog({ user, onClose }: { user?: UserSummary; onClose: () => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const { reload } = useAuth();
  const write = useWrite(['users']);
  const [form, setForm] = useState({ name: user?.name ?? '', email: user?.email ?? '', phone: user?.phone ?? '', roles: user?.roles ?? [] });

  async function save() {
    if (user) {
      await write.mutateAsync(commands.updateUser(user.id, { name: form.name, phone: form.phone || null }));
      if ([...form.roles].sort().join() !== [...user.roles].sort().join()) {
        await write.mutateAsync(commands.setUserRoles(user.id, form.roles));
      }
      // A change to one's own roles changes what this screen may show.
      if (user.id === me.user.id) await reload();
    } else {
      await write.mutateAsync(commands.inviteUser({
        name: form.name, email: form.email, roles: form.roles, ...(form.phone ? { phone: form.phone } : {}),
      }));
    }
    onClose();
  }

  return (
    <Dialog title={t(user ? 'common.edit' : 'staff.invite')} onClose={onClose}>
      <ActionForm submit={t(user ? 'common.save' : 'staff.sendInvite')} onCancel={onClose} onSubmit={save}>
        <Field label={t('common.name')} required maxLength={200} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <Field label={t('common.email')} type="email" required disabled={Boolean(user)} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <Field label={t('common.phone')} type="tel" pattern="\+?[0-9]{6,20}" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
        <RolePicker value={form.roles} onChange={(roles) => setForm({ ...form, roles })} />
      </ActionForm>
    </Dialog>
  );
}

export function Roles() {
  const { t } = useI18n();
  const { can, roleName } = useSession();
  return (
    <>
      <PageHeader title={t('staff.roles')} />
      <StaffTabs />
      {can('role_label.manage') && <Labels />}
      <Card title={t('staff.permissions')}>
        <p className="hint">{t('staff.permissionsNote')}</p>
        <div className="table-scroll" tabIndex={0} role="region" aria-label={t('staff.permissions')}>
          <table>
            <thead>
              <tr>
                <th scope="col">{t('staff.permission')}</th>
                {STAFF_ROLES.map((role) => <th scope="col" key={role}>{roleName(role)}</th>)}
              </tr>
            </thead>
            <tbody>
              {PERMISSIONS.map((permission) => (
                <tr key={permission}>
                  <th scope="row">{t(`permission.${permission}`)}</th>
                  {STAFF_ROLES.map((role) => {
                    const scope = ROLE_PERMISSIONS.find((p) => p.role === role && p.permission === permission)?.scope;
                    return <td key={role}>{scope ? t(`scope.${scope}`) : '—'}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

function Labels() {
  const { t } = useI18n();
  const labels = useRoleLabels(true);
  const write = useWrite(['role-labels']);
  const { reload } = useAuth();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  async function save(role: string, value: string | null) {
    await write.mutateAsync(commands.setRoleLabel(role, value));
    setDrafts((current) => {
      const { [role]: _, ...rest } = current;
      return rest;
    });
    await reload();
  }
  return (
    <Card title={t('staff.labels')}>
      <p className="hint">{t('staff.labelsNote')}</p>
      <ErrorNote error={write.error} />
      <Loaded query={labels}>
        {(rows) => (
          <ul className="plain">
            {rows.map((entry) => (
              <li key={entry.role}>
                <form className="filters" style={{ margin: 0 }} onSubmit={(e) => { e.preventDefault(); void save(entry.role, drafts[entry.role] ?? entry.label).catch(() => undefined); }}>
                  <Field label={t(`role.${entry.role}`)} required maxLength={60} value={drafts[entry.role] ?? entry.label} onChange={(e) => setDrafts({ ...drafts, [entry.role]: e.target.value })} />
                  <Button type="submit">{t('common.save')}</Button>
                  {!entry.isDefault && <Button variant="secondary" onClick={() => void save(entry.role, null).catch(() => undefined)}>{t('staff.useDefault')}</Button>}
                </form>
              </li>
            ))}
          </ul>
        )}
      </Loaded>
    </Card>
  );
}
