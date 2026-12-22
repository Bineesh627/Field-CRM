import type { Permission } from '@core-field/shared-types';
import { Component, type ReactNode, useEffect, useState } from 'react';
import { NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { AssetDetail, AssetList } from '../features/assets.js';
import { AuditHistory } from '../features/audit.js';
import { Calendar } from '../features/calendar.js';
import { CustomerDetail, CustomerList } from '../features/customers.js';
import { Dashboard } from '../features/dashboard.js';
import { DeviceList } from '../features/devices.js';
import { Dispatch } from '../features/dispatch.js';
import { FormEditor, FormList } from '../features/forms.js';
import { JobDetail } from '../features/job-detail.js';
import { JobList } from '../features/jobs.js';
import { LeadDetail, LeadList } from '../features/leads.js';
import { MapView } from '../features/map.js';
import { ServiceRequestList } from '../features/portal.js';
import { ReviewDetail, ReviewList } from '../features/reviews.js';
import { AttendancePage, LeavePage, ShiftsPage } from '../features/workforce.js';
import { Settings } from '../features/settings.js';
import { Roles, StaffList } from '../features/staff.js';
import { JobTypeList, WorkflowEditor, WorkflowList } from '../features/workflows.js';
import { useI18n, type MessageKey } from '../i18n/index.js';
import { Button, PageHeader } from '../ui/index.js';
import { useAuth, useSession } from './session.js';

interface Screen {
  path: string;
  permission: Permission;
  element: ReactNode;
}

/** Hiding a link is a convenience. The API checks the permission on every request. */
const NAV: Array<{ to: string; label: MessageKey; permission?: Permission }> = [
  { to: '/', label: 'nav.dashboard' },
  { to: '/leads', label: 'nav.leads', permission: 'lead.view' },
  { to: '/customers', label: 'nav.customers', permission: 'customer.view' },
  { to: '/assets', label: 'nav.assets', permission: 'asset.view' },
  { to: '/jobs', label: 'nav.jobs', permission: 'job.view' },
  { to: '/requests', label: 'nav.requests', permission: 'job.create' },
  { to: '/dispatch', label: 'nav.dispatch', permission: 'job.assign' },
  { to: '/calendar', label: 'nav.calendar', permission: 'job.view' },
  { to: '/map', label: 'nav.map', permission: 'job.view' },
  { to: '/team/leave', label: 'nav.team', permission: 'staff.leave.request' },
  { to: '/reviews', label: 'nav.reviews', permission: 'sync.review' },
  { to: '/workflows', label: 'nav.workflows', permission: 'template.manage' },
  { to: '/staff', label: 'nav.staff', permission: 'user.view' },
  { to: '/settings', label: 'nav.settings', permission: 'settings.manage' },
  { to: '/audit', label: 'nav.audit', permission: 'audit.view' },
];

const SCREENS: Screen[] = [
  { path: '/leads', permission: 'lead.view', element: <LeadList /> },
  { path: '/leads/:id', permission: 'lead.view', element: <LeadDetail /> },
  { path: '/customers', permission: 'customer.view', element: <CustomerList /> },
  { path: '/customers/:id', permission: 'customer.view', element: <CustomerDetail /> },
  { path: '/assets', permission: 'asset.view', element: <AssetList /> },
  { path: '/assets/:id', permission: 'asset.view', element: <AssetDetail /> },
  { path: '/jobs', permission: 'job.view', element: <JobList /> },
  { path: '/jobs/:id', permission: 'job.view', element: <JobDetail /> },
  { path: '/requests', permission: 'job.create', element: <ServiceRequestList /> },
  { path: '/dispatch', permission: 'job.assign', element: <Dispatch /> },
  { path: '/calendar', permission: 'job.view', element: <Calendar /> },
  { path: '/map', permission: 'job.view', element: <MapView /> },
  { path: '/team/leave', permission: 'staff.leave.request', element: <LeavePage /> },
  { path: '/team/shifts', permission: 'schedule.view', element: <ShiftsPage /> },
  { path: '/team/attendance', permission: 'staff.attendance.record', element: <AttendancePage /> },
  { path: '/reviews', permission: 'sync.review', element: <ReviewList /> },
  { path: '/reviews/:id', permission: 'sync.review', element: <ReviewDetail /> },
  { path: '/workflows', permission: 'template.manage', element: <WorkflowList /> },
  { path: '/workflows/:id', permission: 'template.manage', element: <WorkflowEditor /> },
  { path: '/job-types', permission: 'template.manage', element: <JobTypeList /> },
  { path: '/forms', permission: 'template.manage', element: <FormList /> },
  { path: '/forms/:id', permission: 'template.manage', element: <FormEditor /> },
  { path: '/staff', permission: 'user.view', element: <StaffList /> },
  { path: '/staff/roles', permission: 'user.view', element: <Roles /> },
  { path: '/staff/devices', permission: 'device.revoke', element: <DeviceList /> },
  { path: '/settings', permission: 'settings.manage', element: <Settings section="company" /> },
  { path: '/settings/tax', permission: 'settings.manage', element: <Settings section="tax" /> },
  { path: '/settings/localization', permission: 'settings.manage', element: <Settings section="localization" /> },
  { path: '/audit', permission: 'audit.view', element: <AuditHistory /> },
];

function Notice({ message }: { message: MessageKey }) {
  const { t } = useI18n();
  return <PageHeader title={t(message)} />;
}

/** One broken screen must not take the whole app with it. */
class Boundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function Shell() {
  const { signOut } = useAuth();
  const { me, can } = useSession();
  const { t, language, setLanguage } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setMenuOpen(false), [pathname]);

  return (
    <div className={menuOpen ? 'shell menu-open' : 'shell'}>
      <a className="skip" href="#content">{t('app.skip')}</a>
      <nav className="sidebar" aria-label={t('nav.main')} id="sidebar">
        <strong>{me.tenant.name}</strong>
        <ul>
          {NAV.filter((item) => !item.permission || can(item.permission)).map((item) => (
            <li key={item.to}><NavLink to={item.to} end={item.to === '/'}>{t(item.label)}</NavLink></li>
          ))}
        </ul>
      </nav>
      <div>
        <header className="topbar">
          <button
            type="button"
            className="btn secondary menu-toggle"
            aria-expanded={menuOpen}
            aria-controls="sidebar"
            onClick={() => setMenuOpen(!menuOpen)}
          >
            {t('app.menu')}
          </button>
          <span className="who">{me.user.name}</span>
          <Button variant="secondary" lang={language === 'en' ? 'ar' : 'en'} onClick={() => setLanguage(language === 'en' ? 'ar' : 'en')}>
            {t('app.language')}
          </Button>
          <Button variant="secondary" onClick={() => void signOut()}>{t('app.signOut')}</Button>
        </header>
        <main id="content" tabIndex={-1}>
          <Boundary key={pathname} fallback={<Notice message="state.crashed" />}>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              {SCREENS.map((screen) => (
                <Route
                  key={screen.path}
                  path={screen.path}
                  element={can(screen.permission) ? screen.element : <Notice message="state.forbidden" />}
                />
              ))}
              <Route path="*" element={<Notice message="state.notFound" />} />
            </Routes>
          </Boundary>
        </main>
      </div>
    </div>
  );
}
