import type { Availability, Job, JobAssignment } from '@core-field/shared-types';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { commands, useAvailability, useJobRange, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { dayAvailability, type Span, unavailable } from '../lib/availability.js';
import { addDays, instant, minutesInto, today } from '../lib/time.js';
import { Badge, Button, Card, Dialog, Empty, ErrorNote, Field, Loaded, Ltr, PageHeader } from '../ui/index.js';
import { AssignDialog, isOpen, StatusBadge, UNAVAILABLE_TEXT, usePeople } from './shared.js';

export function Dispatch() {
  const { t } = useI18n();
  const { zone, formatDay, formatDateTime } = useSession();
  const [search, setSearch] = useSearchParams();
  const day = search.get('day') || today(zone);
  const go = (next: string) => setSearch({ day: next }, { replace: true });
  const [assigning, setAssigning] = useState<Job | null>(null);
  const queue = useJobRange({ open: true, unassigned: true, sort: 'priority', order: 'desc' });
  // A day earlier as well, for a job that runs past midnight into this one.
  const scheduled = useJobRange({
    from: instant(addDays(day, -1), '00:00', zone), to: instant(addDays(day, 1), '00:00', zone), sort: 'startsAt',
  });

  const availability = useAvailability({
    from: instant(addDays(day, -1), '00:00', zone), to: instant(addDays(day, 2), '00:00', zone),
  });

  return (
    <>
      <PageHeader title={t('nav.dispatch')} />
      <div className="filters">
        <Button variant="secondary" onClick={() => go(addDays(day, -1))}>{t('dispatch.previousDay')}</Button>
        <Field label={t('dispatch.day')} type="date" value={day} onChange={(e) => e.target.value && go(e.target.value)} />
        <Button variant="secondary" onClick={() => go(addDays(day, 1))}>{t('dispatch.nextDay')}</Button>
        <Button variant="secondary" onClick={() => go(today(zone))}>{t('dispatch.today')}</Button>
      </div>

      <Card title={`${t('dispatch.board')} · ${formatDay(day, { dateStyle: 'full' })}`}>
        <p className="hint">{t('dispatch.timezone', { zone })}</p>
        <ErrorNote error={availability.error} retry={() => void availability.refetch()} />
        <Loaded query={scheduled}>
          {(page) => (
            <>
              {page.nextCursor && <p className="alert info">{t('state.truncated')}</p>}
              <Board day={day} jobs={page.items} availability={availability.data ?? { shifts: [], leave: [] }} />
            </>
          )}
        </Loaded>
      </Card>

      <Card title={t('dispatch.queue')}>
        <Loaded query={queue}>
          {(page) => (page.items.length ? (
            <ul className="plain">
              {page.items.map((job) => (
                <li key={job.id} className="row">
                  <div>
                    <Link to={`/jobs/${job.id}`}><Ltr>#{job.number}</Ltr></Link> <bdi>{job.customerName}</bdi>{' '}
                    <Badge tone={job.priority}>{t(`priority.${job.priority}`)}</Badge>
                    <div className="hint">{job.startsAt ? formatDateTime(job.startsAt) : t('job.unscheduled')}{job.site?.address && <> · <bdi>{job.site.address}</bdi></>}</div>
                  </div>
                  <Button aria-label={t('job.assignTo', { n: job.number })} onClick={() => setAssigning(job)}>{t('job.assign')}</Button>
                </li>
              ))}
            </ul>
          ) : <Empty>{t('dispatch.queueEmpty')}</Empty>)}
        </Loaded>
      </Card>
      {assigning && <AssignDialog job={assigning} day={day} onClose={() => setAssigning(null)} />}
    </>
  );
}

interface Booking extends JobAssignment {
  job: Job;
  from: number;
  to: number;
}

function Board({ day, jobs, availability }: { day: string; jobs: Job[]; availability: Availability }) {
  const { t } = useI18n();
  const { zone, formatTime } = useSession();
  const people = usePeople();
  const [open, setOpen] = useState<{ job: Job; userId: string } | null>(null);
  const bookings: Booking[] = jobs
    .flatMap((job) => job.assignments.map((a) => ({ ...a, job, from: minutesInto(a.startsAt, day, zone), to: minutesInto(a.endsAt, day, zone) })))
    .filter((b) => b.to > b.from);
  const ids = [...new Set([...people.fieldStaff.map((u) => u.id), ...bookings.map((b) => b.userId)])];
  // Working hours, widened to hold anything booked outside them.
  const first = Math.min(7 * 60, ...bookings.map((b) => Math.floor(b.from / 60) * 60));
  const last = Math.max(19 * 60, ...bookings.map((b) => Math.ceil(b.to / 60) * 60));
  const at = (minutes: number) => `${((minutes - first) / (last - first)) * 100}%`;
  const clip = (span: Span) => ({ from: Math.max(span.from, first), to: Math.min(span.to, last) });
  const hours = Array.from({ length: (last - first) / 60 }, (_, i) => first + i * 60);
  if (!ids.length) return <Empty>{t('dispatch.noTechnicians')}</Empty>;

  return (
    <div className="board" tabIndex={0} role="region" aria-label={t('dispatch.board')}>
      <div className="board-grid">
        <div className="board-row" aria-hidden="true">
          <div />
          <div className="track" style={{ minHeight: '1.4rem' }}>
            {hours.map((m) => <span key={m} className="tick" style={{ insetInlineStart: at(m) }}><Ltr>{m / 60}:00</Ltr></span>)}
          </div>
        </div>
        {ids.map((userId) => {
          const mine = bookings.filter((b) => b.userId === userId);
          const name = people.nameOf(userId)!;
          const unfree = dayAvailability(availability, userId, day, zone);
          const bands = ([['off', unfree.off], ['break', unfree.breaks], ['leave', unfree.leave]] as const)
            .flatMap(([reason, spans]) => spans.map((span) => ({ reason, ...clip(span) })))
            .filter((b) => b.to > b.from);
          // Said in words as well as drawn.
          const notes = [...new Set(bands.map((b) => b.reason))].reverse();
          return (
            <div key={userId} className="board-row" role="group" aria-label={name}>
              <div className="board-name">
                <bdi>{name}</bdi>
                <span className="hint">{mine.length ? t('dispatch.booked', { n: mine.length }) : unfree.leave.length ? '' : t('dispatch.free')}</span>
                {notes.map((reason) => <span key={reason} className="hint">{t(UNAVAILABLE_TEXT[reason])}</span>)}
              </div>
              <div className="track">
                {hours.map((m) => <span key={m} className="tick" aria-hidden="true" style={{ insetInlineStart: at(m) }} />)}
                {bands.map((b) => (
                  <span key={`${b.reason}-${b.from}`} className={`away ${b.reason}`} aria-hidden="true"
                    style={{ insetInlineStart: at(b.from), width: `${((b.to - b.from) / (last - first)) * 100}%` }} />
                ))}
                {mine.map((b) => {
                  const clash = isOpen(b.job) && unavailable(availability, userId, b.startsAt, b.endsAt, zone) !== null;
                  return (
                  <button
                    key={b.job.id}
                    type="button"
                    className={`booking ${b.job.exception || clash ? 'exception' : b.job.status.category}`}
                    style={{ insetInlineStart: at(b.from), width: `${((b.to - b.from) / (last - first)) * 100}%` }}
                    onClick={() => setOpen({ job: b.job, userId })}
                  >
                    <span><Ltr>{formatTime(b.startsAt)}–{formatTime(b.endsAt)}</Ltr></span>
                    <span><Ltr>#{b.job.number}</Ltr> <bdi>{b.job.customerName}</bdi></span>
                    {clash && <span>{t('dispatch.conflict')}</span>}
                  </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      {open && <BookingDialog {...open} day={day} onClose={() => setOpen(null)} />}
    </div>
  );
}

function BookingDialog({ job, userId, day, onClose }: { job: Job; userId: string; day: string; onClose: () => void }) {
  const { t } = useI18n();
  const { formatDateTime, can } = useSession();
  const people = usePeople();
  const write = useWrite<Job>(['jobs']);
  const [moving, setMoving] = useState(false);
  if (moving) return <AssignDialog job={job} replacing={userId} day={day} onClose={onClose} />;
  return (
    <Dialog title={t('job.numbered', { n: job.number })} onClose={onClose}>
      <p><bdi>{job.customerName}</bdi></p>
      <p><StatusBadge job={job} /></p>
      <p>{job.startsAt ? formatDateTime(job.startsAt) : t('job.unscheduled')} · <bdi>{people.nameOf(userId)}</bdi></p>
      <ErrorNote error={write.error} />
      <div className="form-actions">
        <Link to={`/jobs/${job.id}`}>{t('common.open')}</Link>
        {can('job.assign') && isOpen(job) && (
          <>
            <Button variant="secondary" onClick={() => setMoving(true)}>{t('job.reassign')}</Button>
            <Button variant="danger" disabled={write.isPending}
              onClick={() => void write.mutateAsync(commands.unassignJob(job.id, job.version, userId)).then(onClose, () => undefined)}>
              {t('job.unassign')}
            </Button>
          </>
        )}
      </div>
    </Dialog>
  );
}
