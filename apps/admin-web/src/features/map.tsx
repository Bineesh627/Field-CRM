import type { Job } from '@core-field/shared-types';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useJobRange } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { addDays, instant, today } from '../lib/time.js';
import { length, suggestOrder } from '../lib/visit-order.js';
import { Button, Card, Empty, Field, Loaded, Ltr, PageHeader, Select } from '../ui/index.js';
import { MapCanvas, type Marker } from './map-canvas.js';
import { AssignDialog, isOpen, StatusBadge, usePeople } from './shared.js';

export function MapView() {
  const { t } = useI18n();
  const { zone, can } = useSession();
  const [search, setSearch] = useSearchParams();
  const day = search.get('day') || today(zone);
  const assignedTo = search.get('assignedTo') ?? '';
  const set = (changes: Record<string, string>) =>
    setSearch({ day, ...(assignedTo ? { assignedTo } : {}), ...changes }, { replace: true });
  const people = usePeople();
  const jobs = useJobRange({
    from: instant(day, '00:00', zone), to: instant(addDays(day, 1), '00:00', zone), sort: 'startsAt', assignedTo,
  });
  return (
    <>
      <PageHeader title={t('nav.map')} />
      <div className="filters">
        <Field label={t('dispatch.day')} type="date" value={day} onChange={(e) => e.target.value && set({ day: e.target.value })} />
        {can('user.view') && (
          <Select label={t('job.technician')} value={assignedTo} placeholder={t('common.all')} onChange={(e) => set({ assignedTo: e.target.value })}
            options={people.assignable.map((u) => [u.id, u.name])} />
        )}
      </div>
      <Loaded query={jobs}>
        {(page) => <Sites jobs={page.items} technician={assignedTo ? people.nameOf(assignedTo) : null} day={day} />}
      </Loaded>
    </>
  );
}

/** Advice only: there is deliberately nothing here that could rebook a visit. */
function SuggestedOrder({ jobs }: { jobs: Job[] }) {
  const { t, language } = useI18n();
  const { formatTime } = useSession();
  // With fewer than three there is only one order once the first is fixed.
  if (jobs.length < 3) return null;
  const booked = jobs.map((job) => ({ job, lat: job.site!.lat!, lng: job.site!.lng! }));
  const suggested = suggestOrder(booked);
  const km = (value: number) => new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(value);
  const saved = length(booked) - length(suggested);
  return (
    <Card title={t('map.suggest')}>
      {saved < 0.1 ? <p>{t('map.suggestNone')}</p> : (
        <>
          <p>{t('map.suggestSaving', { now: km(length(booked)), then: km(length(suggested)) })}</p>
          <ol>
            {suggested.map(({ job }) => (
              <li key={job.id}>
                <Link to={`/jobs/${job.id}`}><Ltr>#{job.number}</Ltr></Link> <bdi>{job.customerName}</bdi>{' '}
                <span className="hint">{t('map.suggestBooked', { time: formatTime(job.startsAt!) })}</span>
              </li>
            ))}
          </ol>
        </>
      )}
      <p className="hint">{t('map.suggestNote')}</p>
    </Card>
  );
}

function Sites({ jobs, technician, day }: { jobs: Job[]; technician: string | null; day: string }) {
  const { t } = useI18n();
  const { can, formatTime } = useSession();
  const people = usePeople();
  const [selected, setSelected] = useState<string | null>(null);
  const [assigning, setAssigning] = useState<Job | null>(null);
  const live = jobs.filter((j) => j.status.category !== 'cancelled');
  const placed = live.filter((j) => j.site?.lat != null && j.site.lng != null);
  const unplaced = live.filter((j) => !placed.includes(j));
  const markers: Marker[] = placed.map((j) => ({
    id: j.id,
    lat: j.site!.lat!,
    lng: j.site!.lng!,
    label: j.number,
    title: t('map.marker', { n: j.number, customer: j.customerName ?? '' }),
    tone: j.status.category === 'done' ? 'done' : j.assignments.length ? '' : 'unassigned',
  }));
  const row = (job: Job) => (
    <li key={job.id} aria-current={selected === job.id ? 'true' : undefined}>
      <div className="row">
        <span>
          <Ltr>{formatTime(job.startsAt!)}</Ltr> <Link to={`/jobs/${job.id}`}><Ltr>#{job.number}</Ltr></Link> <bdi>{job.customerName}</bdi>
        </span>
        {!job.assignments.length && can('job.assign') && isOpen(job) && <Button variant="link" onClick={() => setAssigning(job)}>{t('job.assign')}</Button>}
      </div>
      <div className="hint"><bdi>{job.assignments.length ? job.assignments.map((a) => people.nameOf(a.userId)).join('، ') : t('job.unassigned')}</bdi></div>
      {selected === job.id && <><StatusBadge job={job} /> <bdi>{job.site?.address}</bdi></>}
    </li>
  );
  return (
    <div className="columns">
      <Card title={technician ? t('map.route', { name: technician }) : t('map.title')}>
        <MapCanvas markers={markers} route={technician ? markers : []} selected={selected} onSelect={setSelected} />
        {technician && <p className="hint">{t('map.routeNote')}</p>}
      </Card>
      <div>
        {technician && <SuggestedOrder jobs={placed.filter(isOpen)} />}
        <Card title={t('nav.jobs')}>
          {placed.length ? <ul className="plain">{placed.map(row)}</ul> : <Empty>{t('calendar.noJobs')}</Empty>}
        </Card>
        {unplaced.length > 0 && <Card title={t('map.noPosition')}><ul className="plain">{unplaced.map(row)}</ul></Card>}
      </div>
      {assigning && <AssignDialog job={assigning} day={day} onClose={() => setAssigning(null)} />}
    </div>
  );
}
