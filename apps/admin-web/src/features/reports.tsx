/** Every figure is shown with the rule behind it, and money and stock with their own checks. */
import type {
  DocumentTotalsOnly, ExportJob, FinanceReport as Finance, Metric, Reconciliation, StockReport as Stock, TechnicianMetrics,
} from '@core-field/shared-types';
import { EXPORT_KINDS, type ExportKind } from '@core-field/validation';
import { useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import {
  commands, downloadExport, useExports, useFinanceReport, useOperationsReport, usePersonalReport, useSalesReport, useStockReport, useWrite,
} from '../api/resources.js';
import { useSession } from '../app/session.js';
import { type MessageKey, useI18n } from '../i18n/index.js';
import { today } from '../lib/time.js';
import {
  ActionForm, Badge, Button, Card, DataTable, Empty, ErrorNote, Field, FilterBar, Loaded, Ltr, PageHeader, Pager, Select, Tabs,
} from '../ui/index.js';
import { useListState } from '../ui/list-state.js';
import { plain, useMoney } from './commercial.js';

const TABS = [
  ['/reports/operations', 'report.operations', 'report.view.operations'], ['/reports/sales', 'report.sales', 'report.view.sales'],
  ['/reports/finance', 'report.finance', 'report.view.finance'], ['/reports/stock', 'report.stock', 'report.view.stock'],
  ['/reports/personal', 'report.personal', 'report.view.personal'], ['/reports/exports', 'report.exports', 'report.export'],
] as const;

function ReportTabs() {
  const { t } = useI18n();
  const { can } = useSession();
  const { pathname, search } = useLocation();
  // The chosen period stays when moving between reports.
  return <Tabs label={t('nav.reports')} tabs={TABS.filter(([, , p]) => can(p)).map(([to, key]) => ({ to: `${to}${search}`, label: t(key), current: pathname === to }))} />;
}

/** The whole of this month so far, until another period is chosen. */
function usePeriod() {
  const { zone } = useSession();
  const [search, setSearch] = useSearchParams();
  const now = today(zone);
  const period = { from: search.get('from') || `${now.slice(0, 7)}-01`, to: search.get('to') || now };
  const set = (changes: Partial<typeof period>) => setSearch(new URLSearchParams({ ...period, ...changes }), { replace: true });
  return { period, set };
}

function PeriodBar({ period, set }: ReturnType<typeof usePeriod>) {
  const { t } = useI18n();
  return (
    <FilterBar>
      <Field label={t('report.from')} type="date" required max={period.to} value={period.from} onChange={(e) => e.target.value && set({ from: e.target.value })} />
      <Field label={t('report.to')} type="date" required min={period.from} value={period.to} onChange={(e) => e.target.value && set({ to: e.target.value })} />
    </FilterBar>
  );
}

function useFigure() {
  const { t } = useI18n();
  const money = useMoney();
  return (m: Metric) => {
    if (m.value === null) return '—';
    if (m.unit === 'percent') return `${plain(m.value)}%`;
    if (m.unit === 'money') return money(m.value, m.currency);
    if (m.unit === 'minutes') return t('sla.minutes', { n: plain(m.value) });
    return plain(m.value);
  };
}

function Metrics({ metrics }: { metrics: Metric[] }) {
  const { t, label } = useI18n();
  const figure = useFigure();
  return (
    <>
      <div className="stats">
        {metrics.map((m) => (
          <div key={`${m.key}${m.currency ?? ''}`} className="stat">
            <span>{label('metric', m.key)}</span>
            <b><Ltr>{figure(m)}</Ltr></b>
            {m.outOf !== undefined && <span className="hint">{t('report.outOf', { n: m.outOf })}</span>}
          </div>
        ))}
      </div>
      <Definitions keys={[...new Set(metrics.map((m) => m.key))]} />
    </>
  );
}

function Definitions({ keys }: { keys: string[] }) {
  const { t, label } = useI18n();
  return (
    <details className="card">
      <summary>{t('report.definitions')}</summary>
      <dl>
        {keys.map((key) => <div key={key}><dt><strong>{label('metric', key)}</strong></dt><dd>{label('metricHelp', key)}</dd></div>)}
      </dl>
    </details>
  );
}

function Checks({ reconciliation }: { reconciliation: Reconciliation }) {
  const { t, label } = useI18n();
  return (
    <Card title={t('report.checks')} actions={<Badge tone={reconciliation.balanced ? 'ok' : 'danger'}>{t(reconciliation.balanced ? 'report.balanced' : 'report.notBalanced')}</Badge>}>
      {!reconciliation.balanced && <p className="alert error" role="alert">{t('report.notBalancedText')}</p>}
      <DataTable caption={t('report.checks')} rows={reconciliation.checks} rowKey={(c) => c.key} columns={[
        { header: t('report.check'), cell: (c) => label('check', c.key) },
        { header: t('report.compared'), cell: (c) => <Ltr>{c.compared}</Ltr> },
        { header: t('report.differences'), cell: (c) => <Badge tone={c.differences ? 'danger' : 'ok'}>{c.differences}</Badge> },
      ]} />
    </Card>
  );
}

const PEOPLE_COLUMNS = ['jobs_completed', 'first_time_fix', 'on_time_arrival', 'rating', 'attendance', 'booked'] as const;

function People({ rows }: { rows: TechnicianMetrics[] }) {
  const { t, label } = useI18n();
  const figure = useFigure();
  return (
    <Card title={t('report.people')}>
      <p className="hint">{t('report.peopleHint')}</p>
      <DataTable caption={t('report.people')} rows={rows} rowKey={(r) => r.userId} columns={[
        { header: t('team.person'), cell: (r) => <bdi>{r.name}</bdi> },
        ...PEOPLE_COLUMNS.map((key) => ({
          header: label('metric', key),
          cell: (r: TechnicianMetrics) => { const m = r.metrics.find((x) => x.key === key); return <Ltr>{m ? figure(m) : '—'}</Ltr>; },
        })),
      ]} />
    </Card>
  );
}

export function OperationsReport() {
  const { t } = useI18n();
  const state = usePeriod();
  const report = useOperationsReport(state.period);
  return (
    <>
      <PageHeader title={t('nav.reports')} /><ReportTabs /><PeriodBar {...state} />
      <Loaded query={report}>{(data) => <><Metrics metrics={data.metrics} /><People rows={data.technicians} /></>}</Loaded>
    </>
  );
}

export function PersonalReport() {
  const { t } = useI18n();
  const state = usePeriod();
  const report = usePersonalReport(state.period);
  return (
    <>
      <PageHeader title={t('nav.reports')} /><ReportTabs /><PeriodBar {...state} />
      <Loaded query={report}>{(data) => <><h2><bdi>{data.name}</bdi></h2><Metrics metrics={data.metrics} /></>}</Loaded>
    </>
  );
}

export function SalesReport() {
  const { t, label } = useI18n();
  const state = usePeriod();
  const report = useSalesReport(state.period);
  return (
    <>
      <PageHeader title={t('nav.reports')} /><ReportTabs /><PeriodBar {...state} />
      <Loaded query={report}>
        {(data) => (
          <>
            <Metrics metrics={data.metrics} />
            <Card title={t('dashboard.leadsByStatus')}>
              <DataTable caption={t('dashboard.leadsByStatus')} rows={data.leads} rowKey={(l) => l.status} columns={[
                { header: t('common.status'), cell: (l) => label('leadStatus', l.status) }, { header: t('report.count'), cell: (l) => <Ltr>{l.count}</Ltr> },
              ]} />
            </Card>
          </>
        )}
      </Loaded>
    </>
  );
}

export function FinanceReport() {
  const { t } = useI18n();
  const state = usePeriod();
  const report = useFinanceReport(state.period);
  return (
    <>
      <PageHeader title={t('nav.reports')} /><ReportTabs /><PeriodBar {...state} />
      <Loaded query={report}>
        {(data) => (
          <>
            {!data.currencies.length && <Card><Empty /></Card>}
            {data.currencies.map((c) => <CurrencyFigures key={c.currency} figures={c} />)}
            <Definitions keys={['finance_invoiced', 'finance_net', 'finance_received', 'finance_outstanding', 'finance_ageing', 'finance_tax']} />
            <Checks reconciliation={data.reconciliation} />
          </>
        )}
      </Loaded>
    </>
  );
}

function CurrencyFigures({ figures }: { figures: Finance['currencies'][number] }) {
  const { t } = useI18n();
  const money = useMoney();
  const show = (amount: string) => <Ltr>{money(amount, figures.currency)}</Ltr>;
  const rows: Array<[MessageKey, DocumentTotalsOnly, '' | '−']> = [
    ['report.invoiced', figures.invoiced, ''], ['report.voided', figures.voided, '−'], ['report.credited', figures.credited, '−'], ['report.net', figures.net, ''],
  ];
  const tiles: Array<[MessageKey, string]> = [
    ['report.net', figures.net.total], ['report.received', figures.received], ['report.refunded', figures.refunded],
    ['report.outstanding', figures.outstanding], ['report.overdue', figures.overdue],
  ];
  const { notDue, days30, days60, days90, older } = figures.ageing;
  const ageing: Array<[MessageKey, string]> = [
    ['report.notDue', notDue], ['report.days30', days30], ['report.days60', days60], ['report.days90', days90], ['report.older', older],
  ];
  return (
    <>
      <h2><Ltr>{figures.currency}</Ltr></h2>
      <div className="stats">{tiles.map(([key, value]) => <div key={key} className="stat"><span>{t(key)}</span><b className="amount">{show(value)}</b></div>)}</div>
      <Card title={t('report.documents')}>
        <DataTable caption={t('report.documents')} rows={rows} rowKey={([key]) => key} columns={[
          { header: t('requests.category'), cell: ([key]) => t(key) },
          { header: t('report.count'), cell: ([, x]) => <Ltr>{x.count}</Ltr> },
          { header: t('doc.subtotal'), cell: ([, x, sign]) => <>{sign}{show(x.subtotal)}</> },
          { header: t('doc.tax'), cell: ([, x, sign]) => <>{sign}{show(x.tax)}</> },
          { header: t('doc.rounding'), cell: ([, x, sign]) => <>{sign}{show(x.rounding)}</> },
          { header: t('doc.total'), cell: ([, x, sign]) => <>{sign}{show(x.total)}</> },
        ]} />
      </Card>
      <Card title={t('report.taxes')}>
        <DataTable caption={t('report.taxes')} rows={figures.taxes} rowKey={(x) => `${x.name}${x.ratePercent}`} columns={[
          { header: t('settings.taxName'), cell: (x) => <bdi>{x.name}</bdi> }, { header: t('settings.rate'), cell: (x) => <Ltr>{plain(x.ratePercent)}</Ltr> },
          { header: t('report.invoiced'), cell: (x) => show(x.invoiced) }, { header: t('report.voided'), cell: (x) => show(x.voided) },
          { header: t('report.credited'), cell: (x) => show(x.credited) }, { header: t('report.net'), cell: (x) => show(x.net) },
        ]} />
        <p className="hint">{t('report.taxHint')}</p>
      </Card>
      <Card title={t('report.ageing')}>
        <DataTable caption={t('report.ageing')} rows={ageing} rowKey={([key]) => key} columns={[
          { header: t('report.late'), cell: ([key]) => t(key) }, { header: t('job.amount'), cell: ([, value]) => show(value) },
        ]} />
      </Card>
    </>
  );
}

export function StockReport() {
  const { t } = useI18n();
  const state = usePeriod();
  const report = useStockReport(state.period);
  return (
    <>
      <PageHeader title={t('nav.reports')} /><ReportTabs /><PeriodBar {...state} />
      <Loaded query={report}>
        {(data) => (
          <>
            <Metrics metrics={data.metrics} />
            <Card title={t('report.low')}>
              <DataTable<Stock['low'][number]> caption={t('report.low')} rows={data.low} rowKey={(i) => i.itemId} columns={[
                { header: t('stock.sku'), cell: (i) => <Ltr>{i.sku}</Ltr> }, { header: t('common.name'), cell: (i) => <bdi>{i.name}</bdi> },
                { header: t('stock.onHand'), cell: (i) => <Ltr>{plain(i.onHand)} {i.unit}</Ltr> }, { header: t('stock.minQty'), cell: (i) => <Ltr>{plain(i.minQty)}</Ltr> },
              ]} />
            </Card>
            <Card title={t('stock.movements')}>
              <DataTable<Stock['movements'][number]> caption={t('stock.movements')} rows={data.movements} rowKey={(m) => m.reason} columns={[
                { header: t('stock.kind'), cell: (m) => t(`movement.${m.reason}`) }, { header: t('report.count'), cell: (m) => <Ltr>{m.count}</Ltr> },
                { header: t('doc.quantity'), cell: (m) => <Ltr>{plain(m.qty)}</Ltr> },
              ]} />
            </Card>
            <Checks reconciliation={data.reconciliation} />
          </>
        )}
      </Loaded>
    </>
  );
}

const EXPORT_TONES = { queued: 'pending', completed: 'ok', failed: 'danger', expired: 'neutral' } as const;

export function Exports() {
  const { t } = useI18n();
  const { formatDay, formatDateTime } = useSession();
  const { period, set } = usePeriod();
  const list = useListState({ sort: '', order: 'desc' });
  const { limit, cursor } = list.params();
  const files = useExports({ limit, cursor });
  const write = useWrite<ExportJob>(['exports']);
  const [kind, setKind] = useState<ExportKind>('invoices');
  const [failure, setFailure] = useState<unknown>(null);
  async function download(file: ExportJob) {
    setFailure(null);
    try {
      const url = URL.createObjectURL(await downloadExport(file.id));
      Object.assign(document.createElement('a'), { href: url, download: `${file.kind}_${file.from}_${file.to}.csv` }).click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setFailure(error);
    }
  }
  return (
    <>
      <PageHeader title={t('nav.reports')} /><ReportTabs />
      <Card title={t('export.new')}>
        <ActionForm submit={t('export.request')} onSubmit={() => write.mutateAsync(commands.requestExport({ kind, ...period }))}>
          <div className="pair">
            <Select label={t('export.what')} value={kind} onChange={(e) => setKind(e.target.value as ExportKind)} options={EXPORT_KINDS.map((k) => [k, t(`exportKind.${k}`)])} />
            <Field label={t('report.from')} type="date" required max={period.to} value={period.from} onChange={(e) => set({ from: e.target.value })} />
            <Field label={t('report.to')} type="date" required min={period.from} value={period.to} onChange={(e) => set({ to: e.target.value })} />
          </div>
          <p className="hint">{t('export.hint')}</p>
        </ActionForm>
      </Card>
      <Card title={t('report.exports')}>
        <ErrorNote error={failure} />
        <Loaded query={files}>
          {(page) => (
            <>
              <DataTable<ExportJob> caption={t('report.exports')} rows={page.items} rowKey={(f) => f.id} columns={[
                { header: t('common.date'), cell: (f) => formatDateTime(f.createdAt) }, { header: t('export.what'), cell: (f) => t(`exportKind.${f.kind}`) },
                { header: t('contract.period'), cell: (f) => <>{formatDay(f.from)} – {formatDay(f.to)}</> }, { header: t('export.rows'), cell: (f) => <Ltr>{f.rowCount ?? '—'}</Ltr> },
                { header: t('audit.by'), cell: (f) => <bdi>{f.requestedBy}</bdi> },
                {
                  header: t('common.status'),
                  cell: (f) => (f.status === 'completed'
                    ? <Button variant="link" aria-label={`${t('job.download')} ${t(`exportKind.${f.kind}`)}`} onClick={() => void download(f)}>{t('job.download')}</Button>
                    : <Badge tone={EXPORT_TONES[f.status]}>{t(`exportStatus.${f.status}`)}</Badge>),
                },
              ]} />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
    </>
  );
}
