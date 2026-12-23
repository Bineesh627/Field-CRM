import { Link } from 'react-router-dom';
import { useField } from '../controller.js';
import { FINISHED, type JobView, viewJob } from '../engine/rules.js';
import { Alert, Badge, Page, useFormat, useI18n } from '../ui.js';

/** One word for where a job stands between this phone and the office. */
export function SyncBadge({ view }: { view: JobView }) {
  const { t } = useI18n();
  if (view.gone) return <Badge tone="danger">{t('jobs.gone')}</Badge>;
  if (view.conflicts.length) return <Badge tone="danger">{t('jobs.conflict')}</Badge>;
  if (view.ops.length) return <Badge tone="warn">{t('jobs.waitingCount', { count: view.ops.length })}</Badge>;
  return null;
}

/** A status the office has not confirmed never looks like one it has. */
export function StatusBadge({ view }: { view: JobView }) {
  const { t } = useI18n();
  const { label, category } = view.status;
  return view.statusWaiting
    ? <Badge tone="warn">{t('job.unconfirmed', { status: label })}</Badge>
    : <Badge tone={category}>{label}</Badge>;
}

function JobRow({ view }: { view: JobView }) {
  const { t, label } = useI18n();
  const format = useFormat();
  const { job } = view;
  return (
    <li>
      <Link className="job" to={`/jobs/${job.id}`}>
        <span className="row">
          <strong>{t('jobs.number', { number: job.number })}</strong>
          <StatusBadge view={view} />
        </span>
        <span>{job.typeName}{job.startsAt && <> · <time dateTime={job.startsAt}>{format.dateTime(job.startsAt)}</time></>}</span>
        {job.customer && <bdi>{job.customer.name}</bdi>}
        {job.site?.address && <bdi className="hint">{job.site.address}</bdi>}
        <span className="badges">
          <SyncBadge view={view} />
          {view.changed.length > 0 && <Badge tone="info">{t('jobs.changed')}</Badge>}
          {(job.priority === 'high' || job.priority === 'urgent') && <Badge tone={job.priority}>{label('priority', job.priority)}</Badge>}
        </span>
      </Link>
    </li>
  );
}

export function JobsScreen() {
  const { t } = useI18n();
  const format = useFormat();
  const { jobs, ops, catalog, meta, expired } = useField();
  const views = jobs.map((job) => viewJob(job, ops, catalog))
    .filter((view) => !expired || view.ops.length)
    .sort((a, b) => (a.job.startsAt ?? '').localeCompare(b.job.startsAt ?? ''));
  const today = format.day(new Date().toISOString());
  // Finished on this phone only is still open work.
  const finished = (view: JobView) => FINISHED.has(view.status.category) && !view.statusWaiting;
  const due = (view: JobView) => !view.job.startsAt || format.day(view.job.startsAt) <= today;
  const groups = [
    [t('jobs.today'), views.filter((v) => !finished(v) && due(v))],
    [t('jobs.later'), views.filter((v) => !finished(v) && !due(v))],
    [t('jobs.finished'), views.filter(finished)],
  ] as const;
  return (
    <Page title={t('jobs.title')}>
      {meta.truncated && <Alert tone="warn">{t('jobs.truncated', { count: jobs.length })}</Alert>}
      {!views.length && <p className="hint">{t('jobs.empty')}</p>}
      {groups.map(([title, rows]) => rows.length > 0 && (
        <section key={title}>
          <h2>{title}</h2>
          <ul className="plain">{rows.map((view) => <JobRow key={view.job.id} view={view} />)}</ul>
        </section>
      ))}
    </Page>
  );
}
