/** Leave, shifts and attendance. */
import type { Attendance, Leave, Shift } from '@core-field/shared-types';
import { LEAVE_TYPES, type LeaveType, SHIFT_TYPES, type ShiftType } from '@core-field/validation';
import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ApiFailure } from '../api/client.js';
import { commands, useAttendance, useAvailability, useLeave, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { addDays, dayOf, instant, startOfWeek, timeOf, today } from '../lib/time.js';
import {
  ActionForm, Badge, Button, Card, DataTable, Dialog, ErrorNote, Field, FilterBar, Loaded, Ltr, PageHeader,
  Pager, Select, Tabs, TextArea,
} from '../ui/index.js';
import { useListState } from '../ui/list-state.js';
import { instantsOf, type Slot, SlotFields, slotOf, usePeople } from './shared.js';

const WRITES = ['leave', 'availability'];

function TeamTabs() {
  const { t } = useI18n();
  const { can } = useSession();
  const { pathname } = useLocation();
  const tabs = [
    { to: '/team/leave', label: t('team.leave') },
    ...(can('schedule.view') ? [{ to: '/team/shifts', label: t('team.shifts') }] : []),
    { to: '/team/attendance', label: t('team.attendance') },
  ];
  return <Tabs label={t('nav.team')} tabs={tabs.map((tab) => ({ ...tab, current: pathname === tab.to }))} />;
}

/** Whole company days read as dates; anything else shows its times. */
function usePeriod() {
  const { zone, formatDay, formatDateTime } = useSession();
  return (startsAt: string, endsAt: string) => {
    if (timeOf(startsAt, zone) !== '00:00' || timeOf(endsAt, zone) !== '00:00') {
      return `${formatDateTime(startsAt)} – ${formatDateTime(endsAt)}`;
    }
    const first = dayOf(startsAt, zone);
    const last = addDays(dayOf(endsAt, zone), -1);
    return first === last ? formatDay(first) : `${formatDay(first)} – ${formatDay(last)}`;
  };
}

/* Leave */

export function LeavePage() {
  const { t, label } = useI18n();
  const { me, can } = useSession();
  const people = usePeople();
  const period = usePeriod();
  const list = useListState({ sort: 'startsAt', order: 'desc' });
  const status = list.get('status');
  const requests = useLeave({ status, limit: list.params().limit, cursor: list.params().cursor });
  const write = useWrite<Leave>(WRITES);
  const [asking, setAsking] = useState(false);
  const approver = can('staff.leave.approve');
  const act = (command: ReturnType<typeof commands.decideLeave>) => void write.mutateAsync(command).catch(() => undefined);
  const booked = write.error instanceof ApiFailure
    ? (write.error.details['jobs'] as Array<{ id: string; number: string }> | undefined) : undefined;

  return (
    <>
      <PageHeader title={t('nav.team')} actions={<Button onClick={() => setAsking(true)}>{t('leave.new')}</Button>} />
      <TeamTabs />
      <Card>
        <FilterBar>
          <Select label={t('common.status')} value={status} placeholder={t('common.all')} onChange={(e) => list.set({ status: e.target.value })}
            options={['pending', 'approved', 'rejected', 'cancelled'].map((s) => [s, label('leaveStatus', s)])} />
        </FilterBar>
        <ErrorNote error={write.error} />
        {booked && (
          <ul className="plain">
            {booked.map((job) => <li key={job.id}><Link to={`/jobs/${job.id}`}>{t('job.numbered', { n: job.number })}</Link></li>)}
          </ul>
        )}
        <Loaded query={requests}>
          {(page) => (
            <>
              <DataTable<Leave>
                caption={t('team.leave')}
                rows={page.items}
                rowKey={(l) => l.id}
                empty={status ? t('state.noMatches') : undefined}
                columns={[
                  { header: t('team.person'), cell: (l) => <bdi>{people.nameOf(l.userId)}</bdi> },
                  { header: t('leave.type'), cell: (l) => label('leaveType', l.type) },
                  { header: t('leave.period'), cell: (l) => period(l.startsAt, l.endsAt) },
                  { header: t('common.status'), cell: (l) => <Badge tone={l.status === 'approved' ? 'done' : l.status === 'rejected' ? 'danger' : 'neutral'}>{label('leaveStatus', l.status)}</Badge> },
                  { header: t('common.notes'), cell: (l) => <bdi>{l.note ?? '—'}</bdi> },
                  {
                    header: t('common.actions'),
                    cell: (l) => (
                      <div className="actions">
                        {approver && l.status === 'pending' && (
                          <>
                            <Button disabled={write.isPending} onClick={() => act(commands.decideLeave(l.id, 'approve', l.version))}>{t('leave.approve')}</Button>
                            <Button variant="secondary" disabled={write.isPending} onClick={() => act(commands.decideLeave(l.id, 'reject', l.version))}>{t('leave.reject')}</Button>
                          </>
                        )}
                        {((l.status === 'pending' && (approver || l.userId === me.user.id)) || (l.status === 'approved' && approver)) && (
                          <Button variant="link" disabled={write.isPending} onClick={() => act(commands.decideLeave(l.id, 'cancel', l.version))}>{t('leave.cancel')}</Button>
                        )}
                      </div>
                    ),
                  },
                ]}
              />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {asking && <LeaveDialog onClose={() => setAsking(false)} />}
    </>
  );
}

function LeaveDialog({ onClose }: { onClose: () => void }) {
  const { t, label } = useI18n();
  const { me, zone } = useSession();
  const people = usePeople();
  const write = useWrite<Leave>(WRITES);
  const [form, setForm] = useState({ userId: me.user.id, type: 'annual' as LeaveType, from: '', to: '', note: '' });
  const set = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });
  // Only company-wide access may record someone else's leave.
  const forOthers = me.permissions['staff.leave.request'] === 'all';

  async function save() {
    await write.mutateAsync(commands.requestLeave({
      ...(forOthers ? { userId: form.userId } : {}),
      type: form.type,
      startsAt: instant(form.from, '00:00', zone),
      // The last day is included.
      endsAt: instant(addDays(form.to, 1), '00:00', zone),
      ...(form.note ? { note: form.note } : {}),
    }));
    onClose();
  }

  return (
    <Dialog title={t('leave.new')} onClose={onClose}>
      <ActionForm submit={t('common.create')} onCancel={onClose} onSubmit={save}>
        {forOthers && (
          <Select label={t('team.person')} value={form.userId} onChange={(e) => set({ userId: e.target.value })}
            options={people.list.filter((u) => u.active).map((u) => [u.id, u.name])} />
        )}
        <Select label={t('leave.type')} value={form.type} onChange={(e) => set({ type: e.target.value as LeaveType })}
          options={LEAVE_TYPES.map((type) => [type, label('leaveType', type)])} />
        <div className="pair">
          <Field label={t('leave.from')} type="date" required value={form.from} onChange={(e) => set({ from: e.target.value })} />
          <Field label={t('leave.to')} type="date" required min={form.from} value={form.to} onChange={(e) => set({ to: e.target.value })} />
        </div>
        <TextArea label={t('common.notes')} value={form.note} maxLength={500} onChange={(e) => set({ note: e.target.value })} />
      </ActionForm>
    </Dialog>
  );
}

/* Shifts */

export function ShiftsPage() {
  const { t, label } = useI18n();
  const { zone, can, formatDay, formatTime } = useSession();
  const people = usePeople();
  const list = useListState({ sort: 'startsAt', order: 'asc' });
  const first = startOfWeek(list.get('day') || today(zone));
  const userId = list.get('userId');
  const week = useAvailability({
    from: instant(first, '00:00', zone), to: instant(addDays(first, 7), '00:00', zone), userId,
  });
  const write = useWrite<Shift>(['availability']);
  const [editing, setEditing] = useState<Shift | 'new' | null>(null);
  const manage = can('schedule.manage');

  return (
    <>
      <PageHeader title={t('nav.team')} actions={manage && <Button onClick={() => setEditing('new')}>{t('shift.new')}</Button>} />
      <TeamTabs />
      <Card title={`${formatDay(first)} – ${formatDay(addDays(first, 6))}`}>
        <div className="filters">
          <Button variant="secondary" onClick={() => list.set({ day: addDays(first, -7) })}>{t('calendar.previous')}</Button>
          <Button variant="secondary" onClick={() => list.set({ day: today(zone) })}>{t('dispatch.today')}</Button>
          <Button variant="secondary" onClick={() => list.set({ day: addDays(first, 7) })}>{t('calendar.next')}</Button>
          {manage && (
            <Select label={t('team.person')} value={userId} placeholder={t('common.all')} onChange={(e) => list.set({ userId: e.target.value })}
              options={people.list.filter((u) => u.active).map((u) => [u.id, u.name])} />
          )}
        </div>
        <p className="hint">{t('shift.rule')}</p>
        <p className="hint">{t('dispatch.timezone', { zone })}</p>
        <ErrorNote error={write.error} />
        <Loaded query={week}>
          {(data) => (
            <DataTable<Shift>
              caption={t('team.shifts')}
              rows={data.shifts}
              rowKey={(s) => s.id}
              columns={[
                { header: t('common.date'), cell: (s) => formatDay(dayOf(s.startsAt, zone), { weekday: 'short', day: 'numeric', month: 'short' }) },
                { header: t('team.person'), cell: (s) => <bdi>{people.nameOf(s.userId)}</bdi> },
                { header: t('shift.time'), cell: (s) => <Ltr>{formatTime(s.startsAt)}–{formatTime(s.endsAt)}</Ltr> },
                { header: t('shift.type'), cell: (s) => label('shiftType', s.type) },
                manage && {
                  header: t('common.actions'),
                  cell: (s) => (
                    <div className="actions">
                      <Button variant="secondary" onClick={() => setEditing(s)}>{t('common.edit')}</Button>
                      <Button variant="link" disabled={write.isPending}
                        onClick={() => void write.mutateAsync(commands.updateShift(s.id, { version: s.version, cancelled: true })).catch(() => undefined)}>
                        {t('common.remove')}
                      </Button>
                    </div>
                  ),
                },
              ]}
            />
          )}
        </Loaded>
      </Card>
      {editing && <ShiftDialog shift={editing === 'new' ? undefined : editing} day={first} onClose={() => setEditing(null)} />}
    </>
  );
}

function ShiftDialog({ shift, day, onClose }: { shift?: Shift; day: string; onClose: () => void }) {
  const { t, label } = useI18n();
  const { zone } = useSession();
  const people = usePeople();
  const write = useWrite<Shift>(['availability']);
  const [userId, setUserId] = useState(shift?.userId ?? '');
  const [type, setType] = useState<ShiftType>(shift?.type ?? 'working');
  const [slot, setSlot] = useState<Slot>(() =>
    shift ? slotOf(shift.startsAt, shift.endsAt, zone) : { day, start: '08:00', end: '17:00' });

  async function save() {
    const times = instantsOf(slot, zone)!;
    await write.mutateAsync(shift
      ? commands.updateShift(shift.id, { version: shift.version, type, ...times })
      : commands.createShift({ userId, type, ...times }));
    onClose();
  }

  return (
    <Dialog title={t(shift ? 'shift.edit' : 'shift.new')} onClose={onClose}>
      <ActionForm submit={t(shift ? 'common.save' : 'common.create')} onCancel={onClose} onSubmit={save}>
        {shift ? <p><strong><bdi>{people.nameOf(shift.userId)}</bdi></strong></p> : (
          <Select label={t('team.person')} required value={userId} placeholder={t('common.none')} onChange={(e) => setUserId(e.target.value)}
            options={people.list.filter((u) => u.active).map((u) => [u.id, u.name])} />
        )}
        <Select label={t('shift.type')} value={type} onChange={(e) => setType(e.target.value as ShiftType)}
          options={SHIFT_TYPES.map((s) => [s, label('shiftType', s)])} />
        <SlotFields value={slot} onChange={setSlot} required />
      </ActionForm>
    </Dialog>
  );
}

/* Attendance */

export function AttendancePage() {
  const { t } = useI18n();
  const { me, can, formatDateTime } = useSession();
  const people = usePeople();
  const list = useListState({ sort: 'checkInAt', order: 'desc' });
  const records = useAttendance({ limit: list.params().limit, cursor: list.params().cursor });
  // Only one record can be open, and it is the newest.
  const mine = useAttendance({ userId: me.user.id, limit: 1 });
  const write = useWrite<Attendance>(['attendance']);
  const [correcting, setCorrecting] = useState<Attendance | null>(null);
  const latest = mine.data?.items[0];
  const open = latest && !latest.checkOutAt ? latest : null;
  const manage = can('staff.attendance.manage');

  return (
    <>
      <PageHeader title={t('nav.team')} />
      <TeamTabs />
      <Card title={t('attendance.mine')}>
        <p role="note">{open ? t('attendance.since', { time: formatDateTime(open.checkInAt) }) : t('attendance.out')}</p>
        <ErrorNote error={write.error} />
        <Button disabled={write.isPending || mine.isPending}
          onClick={() => void write.mutateAsync(commands.checkInOut(open ? 'check-out' : 'check-in')).catch(() => undefined)}>
          {t(open ? 'attendance.checkOut' : 'attendance.checkIn')}
        </Button>
      </Card>
      <Card title={t('team.attendance')}>
        <Loaded query={records}>
          {(page) => (
            <>
              <DataTable<Attendance>
                caption={t('team.attendance')}
                rows={page.items}
                rowKey={(r) => r.id}
                columns={[
                  { header: t('team.person'), cell: (r) => <bdi>{people.nameOf(r.userId)}</bdi> },
                  { header: t('attendance.in'), cell: (r) => formatDateTime(r.checkInAt) },
                  { header: t('attendance.outAt'), cell: (r) => (r.checkOutAt ? formatDateTime(r.checkOutAt) : '—') },
                  manage && { header: t('common.actions'), cell: (r) => <Button variant="secondary" onClick={() => setCorrecting(r)}>{t('attendance.correct')}</Button> },
                ]}
              />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {correcting && <CorrectDialog record={correcting} onClose={() => setCorrecting(null)} />}
    </>
  );
}

function CorrectDialog({ record, onClose }: { record: Attendance; onClose: () => void }) {
  const { t } = useI18n();
  const { zone } = useSession();
  const write = useWrite<Attendance>(['attendance']);
  const local = (iso: string | null) => (iso ? `${dayOf(iso, zone)}T${timeOf(iso, zone)}` : '');
  const [from, setFrom] = useState(() => local(record.checkInAt));
  const [to, setTo] = useState(() => local(record.checkOutAt));
  const moment = (value: string) => instant(value.slice(0, 10), value.slice(11, 16), zone);

  async function save() {
    // Only what was changed is sent, so seconds are not lost from the rest.
    await write.mutateAsync(commands.correctAttendance(record.id, {
      version: record.version,
      ...(from !== local(record.checkInAt) ? { checkInAt: moment(from) } : {}),
      ...(to && to !== local(record.checkOutAt) ? { checkOutAt: moment(to) } : {}),
    }));
    onClose();
  }

  return (
    <Dialog title={t('attendance.correct')} onClose={onClose}>
      <ActionForm submit={t('common.save')} onCancel={onClose} onSubmit={save}>
        <Field label={t('attendance.in')} type="datetime-local" required value={from} onChange={(e) => setFrom(e.target.value)} />
        <Field label={t('attendance.outAt')} type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
        <p className="hint">{t('dispatch.timezone', { zone })}</p>
      </ActionForm>
    </Dialog>
  );
}
