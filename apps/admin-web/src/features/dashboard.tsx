import type { DashboardSummary } from '@core-field/shared-types';
import { LEAD_STATUSES, STATUS_CATEGORIES } from '@core-field/validation';
import { Link } from 'react-router-dom';
import { useDashboard } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n, type MessageKey } from '../i18n/index.js';
import { Card, Empty, Loaded, Ltr, PageHeader } from '../ui/index.js';

export function Dashboard() {
  const { t } = useI18n();
  const { me, roleName } = useSession();
  const summary = useDashboard();
  return (
    <>
      <PageHeader title={t('dashboard.welcome', { name: me.user.name })} />
      <p className="hint">{t('dashboard.roles', { roles: me.roles.map(roleName).join('، ') })}</p>
      <Loaded query={summary}>{(data) => <Figures data={data} />}</Loaded>
    </>
  );
}

function Figures({ data }: { data: DashboardSummary }) {
  const { t } = useI18n();
  const stats: Array<[MessageKey, number | undefined, string]> = [
    ['dashboard.today', data.jobs?.today, '/calendar'],
    ['dashboard.open', data.jobs?.open, '/jobs?open=true'],
    ['dashboard.unassigned', data.jobs?.unassigned, '/dispatch'],
    ['dashboard.overdue', data.jobs?.overdue, '/jobs?open=true&sort=startsAt&order=asc'],
    ['dashboard.exceptions', data.jobs?.exceptions, '/jobs?open=true'],
    ['dashboard.completed', data.jobs?.completedThisWeek, '/jobs?category=done'],
    ['dashboard.followUps', data.leads?.followUpsDue, '/leads?sort=nextFollowUpAt&order=asc'],
    ['dashboard.customers', data.customers?.active, '/customers'],
    ['dashboard.assets', data.assets?.active, '/assets'],
  ];
  const shown = stats.filter(([, value]) => value !== undefined);
  if (!shown.length) return <Empty>{t('dashboard.none')}</Empty>;
  return (
    <>
      <div className="stats">
        {shown.map(([key, value, to]) => (
          <Link key={key} to={to} className="stat">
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
