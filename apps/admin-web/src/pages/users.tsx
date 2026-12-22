import { type Me, STAFF_ROLES, type StaffRole, type UserSummary } from '@core-field/shared-types';
import { useRef, useState } from 'react';
import { api } from '../api.js';
import { ActionForm, describeError, ErrorText, Field, useLoad } from '../ui.js';

function RolePicker({ labels, value, onChange }: {
  labels: Me['roleLabels'];
  value: StaffRole[];
  onChange: (roles: StaffRole[]) => void;
}) {
  return (
    <fieldset>
      <legend>Roles</legend>
      {STAFF_ROLES.map((role) => (
        <label key={role} className="check">
          <input
            type="checkbox"
            checked={value.includes(role)}
            onChange={(e) =>
              onChange(e.target.checked ? [...value, role] : value.filter((r) => r !== role))
            }
          />
          {labels[role]}
        </label>
      ))}
    </fieldset>
  );
}

export function Users({ me }: { me: Me }) {
  const canManage = Boolean(me.permissions['user.manage']);
  const users = useLoad<UserSummary[]>('/api/v1/users');
  const [form, setForm] = useState({ name: '', email: '', roles: [] as StaffRole[] });
  const [editing, setEditing] = useState<{ id: string; roles: StaffRole[] } | null>(null);
  // One key per distinct submission: a retry of the same invite cannot create two users.
  const key = useRef(crypto.randomUUID());
  const change = (next: typeof form) => {
    key.current = crypto.randomUUID();
    setForm(next);
  };

  async function act(work: () => Promise<unknown>) {
    try {
      await work();
      await users.reload();
      users.setError(null);
    } catch (failure) {
      users.setError(describeError(failure));
    }
  }

  return (
    <>
      <h1>Users</h1>
      <ErrorText error={users.error} />
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>Roles</th>
            <th>Status</th>
            {canManage && <th>Actions</th>}
          </tr>
        </thead>
        <tbody>
          {users.data?.map((user) => (
            <tr key={user.id}>
              <td>{user.name}</td>
              <td>{user.email}</td>
              <td>
                {editing?.id === user.id ? (
                  <RolePicker labels={me.roleLabels} value={editing.roles} onChange={(roles) => setEditing({ id: user.id, roles })} />
                ) : (
                  user.roles.map((role) => me.roleLabels[role]).join(', ')
                )}
              </td>
              <td>{!user.active ? 'Deactivated' : user.invited ? 'Invited' : 'Active'}</td>
              {canManage && (
                <td>
                  {editing?.id === user.id ? (
                    <>
                      <button
                        onClick={() =>
                          void act(async () => {
                            await api('PUT', `/api/v1/users/${user.id}/roles`, { body: { roles: editing.roles } });
                            setEditing(null);
                          })
                        }
                      >
                        Save
                      </button>
                      <button className="secondary" onClick={() => setEditing(null)}>Cancel</button>
                    </>
                  ) : (
                    <button className="secondary" onClick={() => setEditing({ id: user.id, roles: user.roles })}>
                      Edit roles
                    </button>
                  )}
                  <button
                    className="secondary"
                    onClick={() =>
                      void act(() => api('POST', `/api/v1/users/${user.id}/${user.active ? 'deactivate' : 'activate'}`))
                    }
                  >
                    {user.active ? 'Deactivate' : 'Activate'}
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>

      {canManage && (
        <section>
          <h2>Invite a user</h2>
          <ActionForm
            submit="Send invitation"
            onSubmit={async () => {
              await api('POST', '/api/v1/users', { body: form, idempotencyKey: key.current });
              change({ name: '', email: '', roles: [] });
              await users.reload();
            }}
          >
            <Field label="Name" value={form.name} onChange={(e) => change({ ...form, name: e.target.value })} required />
            <Field label="Email" type="email" value={form.email} onChange={(e) => change({ ...form, email: e.target.value })} required />
            <RolePicker labels={me.roleLabels} value={form.roles} onChange={(roles) => change({ ...form, roles })} />
          </ActionForm>
        </section>
      )}
    </>
  );
}
