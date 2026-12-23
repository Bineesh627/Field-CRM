import type { Permission } from '@core-field/shared-types';
import { Component, type ReactNode, useEffect, useState } from 'react';
import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { AI_PERMISSIONS, SuggestionList } from '../features/ai.js';
import { AssetDetail, AssetList } from '../features/assets.js';
import { AuditHistory } from '../features/audit.js';
import { Calendar } from '../features/calendar.js';
import { CustomerDetail, CustomerList } from '../features/customers.js';
import { Dashboard } from '../features/dashboard.js';
import { DeviceList } from '../features/devices.js';
import { Dispatch } from '../features/dispatch.js';
import { FormEditor, FormList } from '../features/forms.js';
import { AiSettingsPage, WhatsAppSettings } from '../features/integrations.js';
import { JobDetail } from '../features/job-detail.js';
import { JobList } from '../features/jobs.js';
import { LeadDetail, LeadList } from '../features/leads.js';
import { MapView } from '../features/map.js';
import { ConversationList, ConversationScreen } from '../features/messages.js';
import { ServiceRequestList } from '../features/portal.js';
import { ReviewDetail, ReviewList } from '../features/reviews.js';
import { ContractDetail, ContractList } from '../features/contracts.js';
import { InvoiceDetail, InvoiceList } from '../features/invoices.js';
import { QuotationDetail, QuotationList } from '../features/quotations.js';
import { Exports, FinanceReport, OperationsReport, PersonalReport, SalesReport, StockReport } from '../features/reports.js';
import { SlaClocks, SlaHours, SlaPolicies } from '../features/sla.js';
import { HoldList, ItemList, LevelList, MovementList, OrderList, OrderView, PlaceList, ReservationList } from '../features/stock.js';
import { AttendancePage, LeavePage, ShiftsPage } from '../features/workforce.js';
import { Settings } from '../features/settings.js';
import { Roles, StaffList } from '../features/staff.js';
import { JobTypeList, WorkflowEditor, WorkflowList } from '../features/workflows.js';
import { useI18n, type MessageKey } from '../i18n/index.js';
import { Button, PageHeader } from '../ui/index.js';
import { useAuth, useSession } from './session.js';

interface Screen {
  path: string;
  permission: Permission | readonly Permission[];
  element: ReactNode;
}

const REPORTS = [
  ['/reports/operations', 'report.view.operations'], ['/reports/sales', 'report.view.sales'], ['/reports/finance', 'report.view.finance'],
  ['/reports/stock', 'report.view.stock'], ['/reports/personal', 'report.view.personal'],
] as const satisfies ReadonlyArray<readonly [string, Permission]>;

/** Hiding a link is a convenience. The API checks the permission on every request. */
const NAV: Array<{ to: string; label: MessageKey; permission?: Permission | readonly Permission[] }> = [
  { to: '/', label: 'nav.dashboard' },
  { to: '/leads', label: 'nav.leads', permission: 'lead.view' },
  { to: '/customers', label: 'nav.customers', permission: 'customer.view' },
  { to: '/assets', label: 'nav.assets', permission: 'asset.view' },
  { to: '/jobs', label: 'nav.jobs', permission: 'job.view' },
  { to: '/requests', label: 'nav.requests', permission: 'job.create' },
  { to: '/messages', label: 'nav.messages', permission: 'message.view' },
  { to: '/suggestions', label: 'nav.ai', permission: AI_PERMISSIONS },
  { to: '/dispatch', label: 'nav.dispatch', permission: 'job.assign' },
  { to: '/calendar', label: 'nav.calendar', permission: 'job.view' },
  { to: '/map', label: 'nav.map', permission: 'job.view' },
  { to: '/team/leave', label: 'nav.team', permission: 'staff.leave.request' },
  { to: '/reviews', label: 'nav.reviews', permission: 'sync.review' },
  { to: '/sla', label: 'nav.sla', permission: 'sla.view' },
  { to: '/quotations', label: 'nav.quotations', permission: 'quotation.view' },
  { to: '/contracts', label: 'nav.contracts', permission: 'contract.view' },
  { to: '/invoices', label: 'nav.invoices', permission: 'invoice.view' },
  { to: '/stock', label: 'nav.stock', permission: 'inventory.view' },
  { to: '/reports', label: 'nav.reports', permission: REPORTS.map(([, permission]) => permission) },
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
  { path: '/messages', permission: 'message.view', element: <ConversationList /> },
  { path: '/messages/:id', permission: 'message.view', element: <ConversationScreen /> },
  { path: '/suggestions', permission: AI_PERMISSIONS, element: <SuggestionList /> },
  { path: '/dispatch', permission: 'job.assign', element: <Dispatch /> },
  { path: '/calendar', permission: 'job.view', element: <Calendar /> },
  { path: '/map', permission: 'job.view', element: <MapView /> },
  { path: '/team/leave', permission: 'staff.leave.request', element: <LeavePage /> },
  { path: '/team/shifts', permission: 'schedule.view', element: <ShiftsPage /> },
  { path: '/team/attendance', permission: 'staff.attendance.record', element: <AttendancePage /> },
  { path: '/reviews', permission: 'sync.review', element: <ReviewList /> },
  { path: '/reviews/:id', permission: 'sync.review', element: <ReviewDetail /> },
  { path: '/sla', permission: 'sla.view', element: <SlaClocks /> },
  { path: '/sla/policies', permission: 'sla.view', element: <SlaPolicies /> },
  { path: '/sla/hours', permission: 'sla.view', element: <SlaHours /> },
  { path: '/quotations', permission: 'quotation.view', element: <QuotationList /> },
  { path: '/quotations/:id', permission: 'quotation.view', element: <QuotationDetail /> },
  { path: '/contracts', permission: 'contract.view', element: <ContractList /> },
  { path: '/contracts/:id', permission: 'contract.view', element: <ContractDetail /> },
  { path: '/invoices', permission: 'invoice.view', element: <InvoiceList /> },
  { path: '/invoices/:id', permission: 'invoice.view', element: <InvoiceDetail /> },
  { path: '/stock', permission: 'inventory.view', element: <ItemList /> },
  { path: '/stock/levels', permission: 'inventory.view', element: <LevelList /> },
  { path: '/stock/movements', permission: 'inventory.view', element: <MovementList /> },
  { path: '/stock/places', permission: 'inventory.view', element: <PlaceList /> },
  { path: '/stock/reservations', permission: 'inventory.reserve', element: <ReservationList /> },
  { path: '/stock/holds', permission: 'inventory.edit', element: <HoldList /> },
  { path: '/stock/orders', permission: 'purchase_order.manage', element: <OrderList /> },
  { path: '/stock/orders/:id', permission: 'purchase_order.manage', element: <OrderView /> },
  { path: '/reports/operations', permission: 'report.view.operations', element: <OperationsReport /> },
  { path: '/reports/sales', permission: 'report.view.sales', element: <SalesReport /> },
  { path: '/reports/finance', permission: 'report.view.finance', element: <FinanceReport /> },
  { path: '/reports/stock', permission: 'report.view.stock', element: <StockReport /> },
  { path: '/reports/personal', permission: 'report.view.personal', element: <PersonalReport /> },
  { path: '/reports/exports', permission: 'report.export', element: <Exports /> },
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
  { path: '/settings/privacy', permission: 'settings.manage', element: <Settings section="privacy" /> },
  { path: '/settings/whatsapp', permission: 'settings.manage', element: <WhatsAppSettings /> },
  { path: '/settings/ai', permission: 'settings.manage', element: <AiSettingsPage /> },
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
          {NAV.filter((item) => !item.permission || [item.permission].flat().some((p) => can(p))).map((item) => (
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
              <Route path="/reports" element={<Navigate replace to={REPORTS.find(([, p]) => can(p))?.[0] ?? '/'} />} />
              {SCREENS.map((screen) => (
                <Route
                  key={screen.path}
                  path={screen.path}
                  element={[screen.permission].flat().some((p) => can(p)) ? screen.element : <Notice message="state.forbidden" />}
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
