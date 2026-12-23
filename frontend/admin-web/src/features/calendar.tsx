import type { Job } from '@core-field/shared-types';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAvailability, useJobRange } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { dayAvailability } from '../lib/availability.js';
import { addDays, addMonths, dayOf, instant, monthGrid, startOfWeek, today } from '../lib/time.js';
import { Button, Card, Loaded, Ltr, PageHeader, Select } from '../ui/index.js';
import { JobDialog, usePeople } from './shared.js';

const MONTH_LIMIT = 3;

export function Calendar() {
  const { t } = useI18n();
  const { zone, can, formatDay, formatTime } = useSession();
  const [search, setSearch] = useSearchParams();
  const view = search.get('view') === 'month' ? 'month' : 'week';
  const day = search.get('day') || today(zone);
  const assignedTo = search.get('assignedTo') ?? '';
  const set = (changes: Record<string, string>) =>
    setSearch({ view, day, ...(assignedTo ? { assignedTo } : {}), ...changes }, { replace: true });
  const people = usePeople();
  const [creating, setCreating] = useState<string | null>(null);

  const days = view === 'month' ? monthGrid(day) : Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(day), i));
  const jobs = useJobRange({
    from: instant(days[0]!, '00:00', zone), to: instant(addDays(days.at(-1)!, 1), '00:00', zone), sort: 'startsAt', assignedTo,
  });
  const availability = useAvailability(
    {
      from: instant(days[0]!, '00:00', zone), to: instant(addDays(days.at(-1)!, 1), '00:00', zone),
      userId: assignedTo,
    },
    can('schedule.view'),
  );
  /** Who is on leave, and in the week view who has a shift. */
  const team = (d: string) => {
    const data = availability.data;
    if (!data) return null;
    const names = (ids: string[]) => [...new Set(ids)].map((id) => people.nameOf(id)).join('، ');
    const away = names(data.leave.map((l) => l.userId).filter((id) => dayAvailability(data, id, d, zone).leave.length));
    const working = view === 'week'
      ? names(data.shifts.filter((s) => s.type === 'working' && dayOf(s.startsAt, zone) === d).map((s) => s.userId))
      : '';
    return (
      <>
        {away && <p className="hint away-note">{t('calendar.away', { names: away })}</p>}
        {working && <p className="hint">{t('calendar.onShift', { names: working })}</p>}
      </>
    );
  };
  const step = (direction: number) => (view === 'month' ? addMonths(day, direction) : addDays(day, direction * 7));
  const title = view === 'month'
    ? formatDay(day, { month: 'long', year: 'numeric' })
    : `${formatDay(days[0]!)} – ${formatDay(days[6]!)}`;

  const entry = (job: Job) => (
    <Link key={job.id} to={`/jobs/${job.id}`} className="event">
      <Ltr>{formatTime(job.startsAt!)}</Ltr> <Ltr>#{job.number}</Ltr> <bdi>{job.customerName}</bdi>
      {view === 'week' && job.assignments.length > 0 && <div className="hint"><bdi>{job.assignments.map((a) => people.nameOf(a.userId)).join('، ')}</bdi></div>}
    </Link>
  );

  return (
    <>
      <PageHeader title={t('nav.calendar')} actions={can('job.create') && <Button onClick={() => setCreating(today(zone))}>{t('job.new')}</Button>} />
      <div className="filters">
        <div className="actions" role="group" aria-label={t('nav.calendar')}>
          {(['week', 'month'] as const).map((v) => (
            <Button key={v} variant={view === v ? 'primary' : 'secondary'} aria-pressed={view === v} onClick={() => set({ view: v })}>{t(`calendar.${v}`)}</Button>
          ))}
        </div>
        <Button variant="secondary" onClick={() => set({ day: step(-1) })}>{t('calendar.previous')}</Button>
        <Button variant="secondary" onClick={() => set({ day: today(zone) })}>{t('dispatch.today')}</Button>
        <Button variant="secondary" onClick={() => set({ day: step(1) })}>{t('calendar.next')}</Button>
        {can('user.view') && (
          <Select label={t('job.technician')} value={assignedTo} placeholder={t('common.all')} onChange={(e) => set({ assignedTo: e.target.value })}
            options={people.assignable.map((u) => [u.id, u.name])} />
        )}
      </div>
      <Card title={title}>
        <p className="hint">{t('dispatch.timezone', { zone })}</p>
        <Loaded query={jobs}>
          {(page) => {
            const byDay = new Map<string, Job[]>();
            for (const job of page.items) {
              const key = dayOf(job.startsAt!, zone);
              byDay.set(key, [...(byDay.get(key) ?? []), job]);
            }
            return (
              <>
                {page.nextCursor && <p className="alert info">{t('state.truncated')}</p>}
                <div className={view}>
                  {days.map((d) => {
                    const list = byDay.get(d) ?? [];
                    const shown = view === 'month' ? list.slice(0, MONTH_LIMIT) : list;
                    const outside = view === 'month' && d.slice(0, 7) !== day.slice(0, 7);
                    return (
                      <section key={d} className={`day${outside ? ' outside' : ''}${d === today(zone) ? ' today' : ''}`} aria-label={formatDay(d, { dateStyle: 'full' })}>
                        <h3>
                          {view === 'week'
                            ? formatDay(d, { weekday: 'short', day: 'numeric' })
                            : <Button variant="link" onClick={() => set({ view: 'week', day: d })}>{formatDay(d, { day: 'numeric' })}</Button>}
                        </h3>
                        {team(d)}
                        {shown.map(entry)}
                        {list.length > shown.length && <Button variant="link" onClick={() => set({ view: 'week', day: d })}>{t('calendar.more', { n: list.length - shown.length })}</Button>}
                        {view === 'week' && !list.length && <p className="hint">{t('calendar.noJobs')}</p>}
                        {view === 'week' && can('job.create') && <Button variant="link" aria-label={`${t('job.new')} ${formatDay(d)}`} onClick={() => setCreating(d)}>+ {t('common.add')}</Button>}
                      </section>
                    );
                  })}
                </div>
              </>
            );
          }}
        </Loaded>
      </Card>
      {creating && <JobDialog day={creating} onClose={() => setCreating(null)} />}
    </>
  );
}
