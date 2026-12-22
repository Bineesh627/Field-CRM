import type { Me, Permission } from '@core-field/shared-types';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { api, refreshSession, signOut } from './api.js';
import { AuditLog } from './pages/audit.js';
import { ForgotPassword, Login, SetPassword, Signup, VerifySignup } from './pages/public.js';
import { RoleLabels, Settings } from './pages/settings.js';
import { Users } from './pages/users.js';

/** Hiding a link is a convenience. The API checks the permission on every request. */
const SCREENS: Array<{ path: string; title: string; permission: Permission }> = [
  { path: '/users', title: 'Users', permission: 'user.view' },
  { path: '/settings', title: 'Settings', permission: 'settings.manage' },
  { path: '/role-labels', title: 'Role labels', permission: 'role_label.manage' },
  { path: '/audit-log', title: 'Audit log', permission: 'audit.view' },
];

function Workspace({ me, reload, onSignedOut }: {
  me: Me;
  reload: () => Promise<void>;
  onSignedOut: () => void;
}) {
  const allowed = SCREENS.filter((screen) => me.permissions[screen.permission]);
  const screens: Record<string, ReactNode> = {
    '/users': <Users me={me} />,
    '/settings': <Settings />,
    '/role-labels': <RoleLabels onChanged={reload} />,
    '/audit-log': <AuditLog />,
  };
  return (
    <div className="layout">
      <header>
        <strong>{me.tenant.name}</strong>
        <nav>
          <NavLink to="/" end>Home</NavLink>
          {allowed.map((screen) => (
            <NavLink key={screen.path} to={screen.path}>{screen.title}</NavLink>
          ))}
        </nav>
        <span>{me.user.name}</span>
        <button className="secondary" onClick={() => void signOut().finally(onSignedOut)}>Sign out</button>
      </header>
      <main>
        <Routes>
          <Route
            path="/"
            element={
              <>
                <h1>Welcome, {me.user.name}</h1>
                <p>Your roles: {me.roles.map((role) => me.roleLabels[role]).join(', ')}</p>
              </>
            }
          />
          {allowed.map((screen) => (
            <Route key={screen.path} path={screen.path} element={screens[screen.path]} />
          ))}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}

function TenantApp() {
  const [me, setMe] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);
  const navigate = useNavigate();
  const load = useCallback(async () => setMe(await api<Me>('GET', '/api/v1/me')), []);

  useEffect(() => {
    void (async () => {
      try {
        if (await refreshSession()) await load();
      } catch {
        // Not signed in.
      } finally {
        setReady(true);
      }
    })();
  }, [load]);

  if (!ready) return <p className="card">Loading…</p>;
  return (
    <Routes>
      <Route path="/accept-invitation" element={<SetPassword title="Accept your invitation" endpoint="/api/v1/auth/invitation/accept" />} />
      <Route path="/reset-password" element={<SetPassword title="Choose a new password" endpoint="/api/v1/auth/password/reset" />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route
        path="/login"
        element={me ? <Navigate to="/" replace /> : <Login onSignedIn={async () => { await load(); void navigate('/'); }} />}
      />
      <Route
        path="*"
        element={
          me ? (
            <Workspace me={me} reload={load} onSignedOut={() => { setMe(null); void navigate('/login'); }} />
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />
    </Routes>
  );
}

export function App({ tenant }: { tenant: string | null }) {
  if (tenant) return <TenantApp />;
  return (
    <Routes>
      <Route path="/verify-signup" element={<VerifySignup />} />
      <Route path="*" element={<Signup />} />
    </Routes>
  );
}
