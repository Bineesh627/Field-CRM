import type { Permission } from '@core-field/shared-types';
import { Component, type ComponentType, lazy, type ReactElement, type ReactNode, Suspense, type SyntheticEvent, useEffect, useRef, useState } from 'react';
import { matchPath, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import * as icons from '../../../design/icons.js';
import { useTheme } from '../../../design/theme.js';
import { Dashboard } from '../features/dashboard.js';
import { useI18n, type MessageKey } from '../i18n/index.js';
import { Button, Loading, PageHeader } from '../ui/index.js';
import { useAuth, useSession } from './session.js';

const { Icon } = icons;

/**
 * Each feature is downloaded the first time one of its screens is wanted, not before signing in.
 * The path is written out in every line so that the build can see what to split.
 *
 * A screen whose code has arrived is drawn at once. Only one still on its way shows the loading
 * state, which React then holds for at least 300ms.
 */
function screen<P extends object>(load: () => Promise<ComponentType<P>>) {
  let ready: ComponentType<P> | undefined;
  let pending: Promise<{ default: ComponentType<P> }> | undefined;
  const fetch = () => (pending ??= load().then((component) => ({ default: (ready = component) })));
  const Deferred: ComponentType<P> = lazy(fetch);
  function Feature(props: P) {
    // Chosen once: changing it later would rebuild the screen and lose what was typed into it.
    const [Component] = useState(() => ready ?? Deferred);
    return <Component {...props} />;
  }
  // A failure here shows when the screen is drawn.
  return Object.assign(Feature, { preload: () => void fetch().catch(() => undefined) });
}

const SuggestionList = screen(() => import('../features/ai.js').then((m) => m.SuggestionList));
const AssetList = screen(() => import('../features/assets.js').then((m) => m.AssetList));
const AssetDetail = screen(() => import('../features/assets.js').then((m) => m.AssetDetail));
const AuditHistory = screen(() => import('../features/audit.js').then((m) => m.AuditHistory));
const Calendar = screen(() => import('../features/calendar.js').then((m) => m.Calendar));
const ContractList = screen(() => import('../features/contracts.js').then((m) => m.ContractList));
const ContractDetail = screen(() => import('../features/contracts.js').then((m) => m.ContractDetail));
const CustomerList = screen(() => import('../features/customers.js').then((m) => m.CustomerList));
const CustomerDetail = screen(() => import('../features/customers.js').then((m) => m.CustomerDetail));
const DeviceList = screen(() => import('../features/devices.js').then((m) => m.DeviceList));
const Dispatch = screen(() => import('../features/dispatch.js').then((m) => m.Dispatch));
const FormList = screen(() => import('../features/forms.js').then((m) => m.FormList));
const FormEditor = screen(() => import('../features/forms.js').then((m) => m.FormEditor));
const WhatsAppSettings = screen(() => import('../features/integrations.js').then((m) => m.WhatsAppSettings));
const AiSettingsPage = screen(() => import('../features/integrations.js').then((m) => m.AiSettingsPage));
const InvoiceList = screen(() => import('../features/invoices.js').then((m) => m.InvoiceList));
const InvoiceDetail = screen(() => import('../features/invoices.js').then((m) => m.InvoiceDetail));
const JobDetail = screen(() => import('../features/job-detail.js').then((m) => m.JobDetail));
const JobList = screen(() => import('../features/jobs.js').then((m) => m.JobList));
const LeadList = screen(() => import('../features/leads.js').then((m) => m.LeadList));
const LeadDetail = screen(() => import('../features/leads.js').then((m) => m.LeadDetail));
const MapView = screen(() => import('../features/map.js').then((m) => m.MapView));
const ConversationList = screen(() => import('../features/messages.js').then((m) => m.ConversationList));
const ConversationScreen = screen(() => import('../features/messages.js').then((m) => m.ConversationScreen));
const ServiceRequestList = screen(() => import('../features/portal.js').then((m) => m.ServiceRequestList));
const QuotationList = screen(() => import('../features/quotations.js').then((m) => m.QuotationList));
const QuotationDetail = screen(() => import('../features/quotations.js').then((m) => m.QuotationDetail));
const OperationsReport = screen(() => import('../features/reports.js').then((m) => m.OperationsReport));
const SalesReport = screen(() => import('../features/reports.js').then((m) => m.SalesReport));
const FinanceReport = screen(() => import('../features/reports.js').then((m) => m.FinanceReport));
const StockReport = screen(() => import('../features/reports.js').then((m) => m.StockReport));
const PersonalReport = screen(() => import('../features/reports.js').then((m) => m.PersonalReport));
const Exports = screen(() => import('../features/reports.js').then((m) => m.Exports));
const ReviewList = screen(() => import('../features/reviews.js').then((m) => m.ReviewList));
const ReviewDetail = screen(() => import('../features/reviews.js').then((m) => m.ReviewDetail));
const Settings = screen(() => import('../features/settings.js').then((m) => m.Settings));
const SlaClocks = screen(() => import('../features/sla.js').then((m) => m.SlaClocks));
const SlaPolicies = screen(() => import('../features/sla.js').then((m) => m.SlaPolicies));
const SlaHours = screen(() => import('../features/sla.js').then((m) => m.SlaHours));
const StaffList = screen(() => import('../features/staff.js').then((m) => m.StaffList));
const Roles = screen(() => import('../features/staff.js').then((m) => m.Roles));
const ItemList = screen(() => import('../features/stock.js').then((m) => m.ItemList));
const LevelList = screen(() => import('../features/stock.js').then((m) => m.LevelList));
const MovementList = screen(() => import('../features/stock.js').then((m) => m.MovementList));
const PlaceList = screen(() => import('../features/stock.js').then((m) => m.PlaceList));
const ReservationList = screen(() => import('../features/stock.js').then((m) => m.ReservationList));
const HoldList = screen(() => import('../features/stock.js').then((m) => m.HoldList));
const OrderList = screen(() => import('../features/stock.js').then((m) => m.OrderList));
const OrderView = screen(() => import('../features/stock.js').then((m) => m.OrderView));
const WorkflowList = screen(() => import('../features/workflows.js').then((m) => m.WorkflowList));
const WorkflowEditor = screen(() => import('../features/workflows.js').then((m) => m.WorkflowEditor));
const JobTypeList = screen(() => import('../features/workflows.js').then((m) => m.JobTypeList));
const LeavePage = screen(() => import('../features/workforce.js').then((m) => m.LeavePage));
const ShiftsPage = screen(() => import('../features/workforce.js').then((m) => m.ShiftsPage));
const AttendancePage = screen(() => import('../features/workforce.js').then((m) => m.AttendancePage));

interface Screen {
  path: string;
  permission: Permission | readonly Permission[];
  element: ReactNode;
}

const AI_PERMISSIONS = ['ai.review', 'ai.review.dispatch', 'ai.review.leads'] as const satisfies readonly Permission[];

const REPORTS = [
  ['/reports/operations', 'report.view.operations'], ['/reports/sales', 'report.view.sales'], ['/reports/finance', 'report.view.finance'],
  ['/reports/stock', 'report.view.stock'], ['/reports/personal', 'report.view.personal'],
] as const satisfies ReadonlyArray<readonly [string, Permission]>;

interface NavItem {
  to: string;
  label: MessageKey;
  icon: string;
  permission?: Permission | readonly Permission[];
}

/** Hiding a link is a convenience. The API checks the permission on every request. */
const NAV: Array<{ heading?: MessageKey; items: NavItem[] }> = [
  { items: [{ to: '/', label: 'nav.dashboard', icon: icons.home }] },
  {
    heading: 'nav.group.people',
    items: [
      { to: '/leads', label: 'nav.leads', icon: icons.lead, permission: 'lead.view' },
      { to: '/customers', label: 'nav.customers', icon: icons.people, permission: 'customer.view' },
      { to: '/assets', label: 'nav.assets', icon: icons.equipment, permission: 'asset.view' },
    ],
  },
  {
    heading: 'nav.group.work',
    items: [
      { to: '/jobs', label: 'nav.jobs', icon: icons.jobs, permission: 'job.view' },
      { to: '/requests', label: 'nav.requests', icon: icons.inbox, permission: 'job.create' },
      { to: '/messages', label: 'nav.messages', icon: icons.message, permission: 'message.view' },
      { to: '/suggestions', label: 'nav.ai', icon: icons.spark, permission: AI_PERMISSIONS },
    ],
  },
  {
    heading: 'nav.group.plan',
    items: [
      { to: '/dispatch', label: 'nav.dispatch', icon: icons.route, permission: 'job.assign' },
      { to: '/calendar', label: 'nav.calendar', icon: icons.calendar, permission: 'job.view' },
      { to: '/map', label: 'nav.map', icon: icons.map, permission: 'job.view' },
      { to: '/team/leave', label: 'nav.team', icon: icons.team, permission: 'staff.leave.request' },
      { to: '/reviews', label: 'nav.reviews', icon: icons.review, permission: 'sync.review' },
      { to: '/sla', label: 'nav.sla', icon: icons.clock, permission: 'sla.view' },
    ],
  },
  {
    heading: 'nav.group.money',
    items: [
      { to: '/quotations', label: 'nav.quotations', icon: icons.quote, permission: 'quotation.view' },
      { to: '/contracts', label: 'nav.contracts', icon: icons.contract, permission: 'contract.view' },
      { to: '/invoices', label: 'nav.invoices', icon: icons.invoice, permission: 'invoice.view' },
      { to: '/stock', label: 'nav.stock', icon: icons.stock, permission: 'inventory.view' },
      { to: '/reports', label: 'nav.reports', icon: icons.report, permission: REPORTS.map(([, permission]) => permission) },
    ],
  },
  {
    heading: 'nav.group.admin',
    items: [
      { to: '/workflows', label: 'nav.workflows', icon: icons.workflow, permission: 'template.manage' },
      { to: '/staff', label: 'nav.staff', icon: icons.badge, permission: 'user.view' },
      { to: '/settings', label: 'nav.settings', icon: icons.settings, permission: 'settings.manage' },
      { to: '/audit', label: 'nav.audit', icon: icons.audit, permission: 'audit.view' },
    ],
  },
];

/** The bottom bar on a phone takes the first four of these that the person may use. */
const QUICK = ['/', '/jobs', '/customers', '/calendar', '/stock', '/assets'];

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

/** Starts fetching the code for an address, ahead of drawing it. */
function preload(pathname: string): void {
  const found = SCREENS.find((entry) => matchPath(entry.path, pathname));
  ((found?.element as ReactElement | undefined)?.type as { preload?: () => void } | undefined)?.preload?.();
}

// The screen in the address bar is fetched while the session is being checked, not after it.
preload(window.location.pathname);

function Notice({ message }: { message: MessageKey }) {
  const { t } = useI18n();
  return <PageHeader title={t(message)} />;
}

/** A screen that could not be drawn, or whose code could not be fetched, for example after an update. */
function Crashed() {
  const { t } = useI18n();
  return (
    <>
      <Notice message="state.crashed" />
      <Button onClick={() => window.location.reload()}>{t('state.reload')}</Button>
    </>
  );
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

/** While the drawer is open it takes the keyboard, closes on Escape and gives the focus back. */
function useDrawer() {
  const [open, setOpen] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    // On a wide screen the menu is always there, so nothing may stay switched off behind it.
    const wide = window.matchMedia?.('(min-width: 64.01rem)');
    const widened = () => wide?.matches && setOpen(false);
    document.addEventListener('keydown', escape);
    wide?.addEventListener('change', widened);
    return () => {
      document.removeEventListener('keydown', escape);
      wide?.removeEventListener('change', widened);
      // After the content behind is usable again.
      setTimeout(() => opener?.isConnected && opener.focus());
    };
  }, [open]);
  return { open, setOpen, closeButton };
}

export function Shell() {
  const { signOut } = useAuth();
  const { me, can } = useSession();
  const { t, language, setLanguage } = useI18n();
  const { open, setOpen, closeButton } = useDrawer();
  const { pathname } = useLocation();
  const { theme, toggle } = useTheme();
  const themeLabel = t(theme === 'dark' ? 'theme.toLight' : 'theme.toDark');
  const initials = me.user.name.split(/\s+/).slice(0, 2).map((word) => [...word][0] ?? '').join('');

  const allowed = (item: NavItem) => !item.permission || [item.permission].flat().some((p) => can(p));
  const groups = NAV.map((group) => ({ ...group, items: group.items.filter(allowed) })).filter((group) => group.items.length);
  const everything = groups.flatMap((group) => group.items);
  const quick = QUICK.flatMap((to) => everything.find((item) => item.to === to) ?? []).slice(0, 4);

  // The screens one tap away on a phone are fetched once the first one has settled.
  const ahead = quick.map((item) => item.to).join();
  useEffect(() => {
    const timer = setTimeout(() => ahead.split(',').forEach(preload), 1500);
    return () => clearTimeout(timer);
  }, [ahead]);
  /** A link about to be used: a head start of a moment is usually all its screen needs. */
  const reach = (event: SyntheticEvent) => {
    const link = (event.target as Element).closest('a');
    if (link) preload(new URL(link.href).pathname);
  };

  return (
    <div className={open ? 'shell menu-open' : 'shell'}>
      <a className="skip" href="#content">{t('app.skip')}</a>
      {/* Choosing the screen already shown does not change the address, so it closes the menu here. */}
      <nav className="sidebar" aria-label={t('nav.main')} id="sidebar" onPointerOver={reach} onFocus={reach}
        onClick={(e) => (e.target as Element).closest('a') && setOpen(false)}>
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <span className="brand-name"><strong>{me.tenant.name}</strong><small>Core Field</small></span>
          <button type="button" ref={closeButton} className="drawer-close" aria-label={t('common.close')} onClick={() => setOpen(false)}>
            <Icon path={icons.close} />
          </button>
        </div>
        {groups.map((group) => (
          <div key={group.heading ?? 'top'}>
            {group.heading && <p className="nav-heading">{t(group.heading)}</p>}
            <ul>
              {group.items.map((item) => (
                <li key={item.to}>
                  <NavLink to={item.to} end={item.to === '/'}><Icon path={item.icon} />{t(item.label)}</NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="scrim" aria-hidden="true" onClick={() => setOpen(false)} />
      <div className="content-column" inert={open}>
        <header className="topbar">
          <strong className="tenant"><span className="brand-mark" aria-hidden="true" /><bdi>{me.tenant.name}</bdi></strong>
          <span className="who"><span className="avatar" aria-hidden="true">{initials}</span><bdi>{me.user.name}</bdi></span>
          <Button variant="secondary" className="icon-only" aria-label={themeLabel} title={themeLabel} onClick={toggle}>
            <Icon path={theme === 'dark' ? icons.sun : icons.moon} />
          </Button>
          <Button variant="secondary" lang={language === 'en' ? 'ar' : 'en'} onClick={() => setLanguage(language === 'en' ? 'ar' : 'en')}>
            {t('app.language')}
          </Button>
          <Button variant="secondary" className="signout" onClick={() => void signOut()}><Icon path={icons.signOut} /><span>{t('app.signOut')}</span></Button>
        </header>
        <main id="content" tabIndex={-1}>
          <Boundary key={pathname} fallback={<Crashed />}>
            <Suspense fallback={<Loading />}>
              <Routes>
                <Route path="/" element={<Dashboard />} />
                <Route path="/reports" element={<Navigate replace to={REPORTS.find(([, p]) => can(p))?.[0] ?? '/'} />} />
                {SCREENS.map((entry) => (
                  <Route
                    key={entry.path}
                    path={entry.path}
                    element={[entry.permission].flat().some((p) => can(p)) ? entry.element : <Notice message="state.forbidden" />}
                  />
                ))}
                <Route path="*" element={<Notice message="state.notFound" />} />
              </Routes>
            </Suspense>
          </Boundary>
        </main>
      </div>
      <nav className="tabbar" aria-label={t('nav.quick')} inert={open}>
        {quick.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.to === '/'}><Icon path={item.icon} /><span>{t(item.label)}</span></NavLink>
        ))}
        <button type="button" aria-expanded={open} aria-controls="sidebar" onClick={() => setOpen(true)}>
          <Icon path={icons.menu} /><span>{t('app.menu')}</span>
        </button>
      </nav>
    </div>
  );
}
