import type { DashboardSummary } from '@core-field/shared-types';
import { LEAD_STATUSES, STATUS_CATEGORIES } from '@core-field/validation';
import { Link } from 'react-router-dom';
import * as icons from '../../../design/icons.js';
import { useDashboard } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n, type MessageKey } from '../i18n/index.js';
import { Card, Empty, Loaded, Ltr, PageHeader } from '../ui/index.js';

export function Dashboard() {
  const { t } = useI18n();
  const { me, roleName, locale, zone } = useSession();
  const today = new Intl.DateTimeFormat(locale, { timeZone: zone, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  const summary = useDashboard();
  return (
    <>
      <div className="hero">
        <p className="eyebrow">{today}</p>
        <PageHeader title={t('dashboard.welcome', { name: me.user.name })} />
        <p className="chip">{t('dashboard.roles', { roles: me.roles.map(roleName).join('، ') })}</p>
      </div>
      <Loaded query={summary}>{(data) => <Figures data={data} />}</Loaded>
    </>
  );
}

function Figures({ data }: { data: DashboardSummary }) {
  const { t } = useI18n();
  const stats: Array<[MessageKey, number | undefined, string, string]> = [
    ['dashboard.today', data.jobs?.today, '/calendar', icons.calendar],
    ['dashboard.open', data.jobs?.open, '/jobs?open=true', icons.jobs],
    ['dashboard.unassigned', data.jobs?.unassigned, '/dispatch', icons.route],
    ['dashboard.overdue', data.jobs?.overdue, '/jobs?open=true&sort=startsAt&order=asc', icons.clock],
    ['dashboard.exceptions', data.jobs?.exceptions, '/jobs?open=true', icons.alert],
    ['dashboard.completed', data.jobs?.completedThisWeek, '/jobs?category=done', icons.check],
    ['dashboard.followUps', data.leads?.followUpsDue, '/leads?sort=nextFollowUpAt&order=asc', icons.lead],
    ['dashboard.customers', data.customers?.active, '/customers', icons.people],
    ['dashboard.assets', data.assets?.active, '/assets', icons.equipment],
  ];
  const shown = stats.filter(([, value]) => value !== undefined);
  if (!shown.length) return <Empty>{t('dashboard.none')}</Empty>;
  return (
    <>
      <div className="stats">
        {shown.map(([key, value, to, icon]) => (
          <Link key={key} to={to} className="stat">
            <icons.Icon path={icon} />
            <span>{t(key)}</span>
            <b><Ltr>{value}</Ltr></b>
          </Link>
        ))}
      </div>
      <div className="columns">
        {data.jobs && (
          <Card title={t('dashboard.byStage')}>
            <Bars rows={STATUS_CATEGORIES.map((c) => [t(`category.${c}`), data.jobs!.byCategory[c] ?? 0])} />
          </Card>
        )}
        {data.leads && (
          <Card title={t('dashboard.leadsByStatus')}>
            <Bars rows={LEAD_STATUSES.map((s) => [t(`leadStatus.${s}`), data.leads!.byStatus[s] ?? 0])} />
          </Card>
        )}
      </div>
    </>
  );
}

function Bars({ rows }: { rows: Array<[string, number]> }) {
  const max = Math.max(1, ...rows.map(([, n]) => n));
  return (
    <ul className="bars">
      {rows.map(([name, value]) => (
        <li key={name}>
          <span>{name}</span>
          <span aria-hidden="true"><span className="bar" style={{ width: `${(value / max) * 100}%` }} /></span>
          <Ltr>{value}</Ltr>
        </li>
      ))}
    </ul>
  );
}
