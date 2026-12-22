/** Pieces several screens share: people, statuses, pickers and the job dialogs. */
import { type Job, resolvePermissions, type UserSummary } from '@core-field/shared-types';
import { PRIORITIES, type Priority } from '@core-field/validation';
import { useState } from 'react';
import { commands, useAssets, useAvailability, useContracts, useCustomer, useCustomers, useJobTypes, useUsers, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { unavailable } from '../lib/availability.js';
import { addDays, dayOf, instant, timeOf, today } from '../lib/time.js';
import { ActionForm, Badge, Dialog, Field, Select, TextArea } from '../ui/index.js';
import { useDebounced } from '../ui/list-state.js';

export const UNAVAILABLE_TEXT = {
  leave: 'dispatch.onLeave', break: 'dispatch.break', off: 'dispatch.offShift',
} as const;

/** Staff, for names and pickers. Only callers with user.view may list them. */
export function usePeople() {
  const { me, can } = useSession();
  const users = useUsers(can('user.view'));
  const list: UserSummary[] = users.data ?? [];
  return {
    list,
    error: users.error,
    nameOf: (id: string | null) =>
      id === null ? null : id === me.user.id ? me.user.name : (list.find((u) => u.id === id)?.name ?? id.slice(0, 8)),
    /** Who the server will accept on a job. */
    assignable: list.filter((u) => u.active && resolvePermissions(u.roles)['execution.edit']),
    /** Who normally goes to site, and so has a row on the board even when free. */
    fieldStaff: list.filter((u) => u.active && u.roles.some((r) => r === 'field_worker' || r === 'surveyor')),
  };
}

export function StatusBadge({ job }: { job: Job }) {
  const { t } = useI18n();
  // The company's own status name, with the fixed stage for colour and for other languages.
  return (
    <>
      <Badge tone={job.status.category}><bdi>{job.status.label}</bdi></Badge>{' '}
      <span className="hint">{t(`category.${job.status.category}`)}</span>
      {job.exception && <> <Badge tone="danger">{t(`exception.${job.exception}`)}</Badge></>}
    </>
  );
}

export const isOpen = (job: Job) => job.status.category !== 'done' && job.status.category !== 'cancelled';

/** Search, then choose: a directory is too long for a plain list. */
export function CustomerPicker({ value, onChange }: { value: string; onChange: (id: string, name: string) => void }) {
  const { t } = useI18n();
  const [term, setTerm] = useState('');
  const [chosen, setChosen] = useState<[string, string] | null>(null);
  const found = useCustomers({ q: useDebounced(term), limit: 20, sort: 'name' });
  const options = (found.data?.items ?? []).map((c) => [c.id, c.name] as [string, string]);
  // The choice stays listed when a new search no longer includes it.
  if (chosen && chosen[0] === value && !options.some(([id]) => id === value)) options.unshift(chosen);
  return (
    <div className="pair">
      <Field label={t('customer.find')} type="search" value={term} onChange={(e) => setTerm(e.target.value)} />
      <Select
        label={t('customer.pick')}
        required
        value={value}
        placeholder={t('customer.choose')}
        options={options}
        onChange={(e) => {
          const name = options.find(([id]) => id === e.target.value)?.[1] ?? '';
          setChosen([e.target.value, name]);
          onChange(e.target.value, name);
        }}
      />
    </div>
  );
}

export interface Slot {
  day: string;
  start: string;
  end: string;
}

export const emptySlot: Slot = { day: '', start: '', end: '' };

export function slotOf(startsAt: string | null, endsAt: string | null, zone: string): Slot {
  return startsAt && endsAt
    ? { day: dayOf(startsAt, zone), start: timeOf(startsAt, zone), end: timeOf(endsAt, zone) }
    : emptySlot;
}

/** Null when nothing was entered. An end before the start means the job runs past midnight. */
export function instantsOf(slot: Slot, zone: string): { startsAt: string; endsAt: string } | null {
  if (!slot.day || !slot.start || !slot.end) return null;
  const endDay = slot.end <= slot.start ? addDays(slot.day, 1) : slot.day;
  return { startsAt: instant(slot.day, slot.start, zone), endsAt: instant(endDay, slot.end, zone) };
}

export function SlotFields({ value, onChange, required }: { value: Slot; onChange: (slot: Slot) => void; required?: boolean }) {
  const { t } = useI18n();
  const { zone } = useSession();
  // One filled field asks for the other two.
  const needed = required || Boolean(value.day || value.start || value.end);
  return (
    <fieldset>
      <legend>{t('job.schedule')}</legend>
      <div className="pair">
        <Field label={t('common.date')} type="date" required={needed} value={value.day} onChange={(e) => onChange({ ...value, day: e.target.value })} />
        <Field label={t('job.start')} type="time" required={needed} value={value.start} onChange={(e) => onChange({ ...value, start: e.target.value })} />
        <Field label={t('job.end')} type="time" required={needed} value={value.end} onChange={(e) => onChange({ ...value, end: e.target.value })} />
      </div>
      <p className="hint">{t('dispatch.timezone', { zone })}</p>
    </fieldset>
  );
}

export function JobDialog({
  job, customer, contractId, day, onClose, onSaved,
}: {
  job?: Job;
  customer?: [id: string, name: string];
  contractId?: string;
  day?: string;
  onClose: () => void;
  onSaved?: (job: Job) => void;
}) {
  const { t, label } = useI18n();
  const { zone, can } = useSession();
  const [form, setForm] = useState({
    contractId: job?.contractId ?? contractId ?? '',
    customerId: job?.customerId ?? customer?.[0] ?? '',
    jobTypeId: job?.jobTypeId ?? '',
    locationId: job?.locationId ?? '',
    assetId: job?.assetId ?? '',
    description: job?.description ?? '',
    priority: job?.priority ?? 'normal',
  });
  const [slot, setSlot] = useState<Slot>(() =>
    job ? slotOf(job.startsAt, job.endsAt, zone) : day ? { day, start: '09:00', end: '10:00' } : emptySlot);
  const types = useJobTypes();
  const detail = useCustomer(form.customerId || null);
  const assets = useAssets({ customerId: form.customerId, limit: 100 }, Boolean(form.customerId));
  const contracts = useContracts({ customerId: form.customerId, usable: true, limit: 50 }, Boolean(form.customerId) && can('contract.view'));
  const write = useWrite<Job>(['jobs', 'contracts']);
  const set = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });

  async function save() {
    const times = instantsOf(slot, zone);
    const schedule = times ?? { startsAt: null, endsAt: null };
    const saved = await write.mutateAsync(
      job
        ? commands.updateJob(job.id, {
            version: job.version,
            jobTypeId: form.jobTypeId,
            locationId: form.locationId || null,
            assetId: form.assetId || null,
            description: form.description || null,
            priority: form.priority,
            ...(form.contractId === (job.contractId ?? '') ? {} : { contractId: form.contractId || null }),
            // Sent only when changed, so that bookings are not moved by an unrelated edit.
            ...(schedule.startsAt === job.startsAt && schedule.endsAt === job.endsAt ? {} : schedule),
          })
        : commands.createJob({
            customerId: form.customerId,
            jobTypeId: form.jobTypeId,
            ...(form.locationId ? { locationId: form.locationId } : {}),
            ...(form.assetId ? { assetId: form.assetId } : {}),
            ...(form.contractId ? { contractId: form.contractId } : {}),
            ...(form.description ? { description: form.description } : {}),
            priority: form.priority,
            ...(times ?? {}),
          }),
    );
    onSaved?.(saved);
    onClose();
  }

  return (
    <Dialog title={job ? t('job.editDetails') : t('job.new')} onClose={onClose}>
      <ActionForm submit={t(job ? 'common.save' : 'common.create')} onCancel={onClose} onSubmit={save}>
        {!job && !customer && <CustomerPicker value={form.customerId} onChange={(customerId) => set({ customerId, locationId: '', assetId: '', contractId: '' })} />}
        {customer && <p><strong><bdi>{customer[1]}</bdi></strong></p>}
        <Select
          label={t('job.type')}
          required
          value={form.jobTypeId}
          placeholder={t('common.none')}
          onChange={(e) => set({ jobTypeId: e.target.value })}
          options={(types.data ?? []).filter((x) => x.active || x.id === job?.jobTypeId).map((x) => [x.id, x.name])}
        />
        <div className="pair">
          <Select label={t('job.location')} value={form.locationId} placeholder={t('common.none')} onChange={(e) => set({ locationId: e.target.value })}
            options={(detail.data?.locations ?? []).map((l) => [l.id, l.label])} />
          <Select label={t('job.equipment')} value={form.assetId} placeholder={t('common.none')} onChange={(e) => set({ assetId: e.target.value })}
            options={(assets.data?.items ?? []).map((a) => [a.id, `${a.code} ${a.name ?? ''}`])} />
        </div>
        {can('contract.view') && (Boolean(contracts.data?.items.length) || form.contractId) && (
          <Select label={t('job.contract')} hint={t('job.contractHint')} value={form.contractId} placeholder={t('common.none')} onChange={(e) => set({ contractId: e.target.value })}
            options={[
              ...(contracts.data?.items ?? []).map((c) => [c.id, `#${c.number} ${c.name} (${c.visitsUsed}/${c.visitsTotal})`] as const),
              ...(form.contractId && !contracts.data?.items.some((c) => c.id === form.contractId) ? [[form.contractId, t('job.currentContract')] as const] : []),
            ]} />
        )}
        <TextArea label={t('common.description')} value={form.description} maxLength={4000} onChange={(e) => set({ description: e.target.value })} />
        <Select label={t('job.priority')} value={form.priority} onChange={(e) => set({ priority: e.target.value as Priority })}
          options={PRIORITIES.map((p) => [p, label('priority', p)])} />
        <SlotFields value={slot} onChange={setSlot} />
      </ActionForm>
    </Dialog>
  );
}

/** Books a technician. With `replacing`, moves the booking to the new person. */
export function AssignDialog({ job: opened, replacing, day, onClose }: { job: Job; replacing?: string; day?: string; onClose: () => void }) {
  // Scheduling changes the version, so a second try after a refusal must use the newer copy.
  const [scheduled, setScheduled] = useState<Job | null>(null);
  const job = scheduled ?? opened;
  const { t } = useI18n();
  const { zone, can } = useSession();
  const people = usePeople();
  const write = useWrite<Job>(['jobs']);
  const current = job.assignments.find((a) => a.userId === replacing);
  const [userId, setUserId] = useState('');
  const [slot, setSlot] = useState<Slot>(() => {
    const booked = slotOf(current?.startsAt ?? job.startsAt, current?.endsAt ?? job.endsAt, zone);
    return booked.day ? booked : { day: day ?? today(zone), start: '09:00', end: '10:00' };
  });

  // A warning only: the server decides when the booking is made.
  const times = instantsOf(slot, zone);
  const availability = useAvailability(
    { from: times?.startsAt, to: times?.endsAt }, can('schedule.view') && times !== null);
  const why = (id: string) => {
    const reason = times && availability.data ? unavailable(availability.data, id, times.startsAt, times.endsAt, zone) : null;
    return reason ? ` — ${t(UNAVAILABLE_TEXT[reason])}` : '';
  };

  async function assign() {
    const times = instantsOf(slot, zone)!;
    let { version } = job;
    // An unscheduled job takes its time from the first booking, so it appears on the calendar.
    const scheduleJob = !job.startsAt && can('job.edit');
    if (scheduleJob) {
      const updated = await write.mutateAsync(commands.updateJob(job.id, { version, ...times }));
      setScheduled(updated);
      version = updated.version;
    }
    const assigned = await write.mutateAsync(
      commands.assignJob(job.id, { version, userId, ...(scheduleJob ? {} : times) }),
    );
    // The new booking is made first: if it is refused, nobody has been taken off the job.
    if (replacing) await write.mutateAsync(commands.unassignJob(job.id, assigned.version, replacing));
    onClose();
  }

  return (
    <Dialog title={t('job.assignTo', { n: job.number })} onClose={onClose}>
      {job.customerName && <p><bdi>{job.customerName}</bdi></p>}
      <ActionForm submit={t(replacing ? 'job.reassign' : 'job.assign')} onCancel={onClose} onSubmit={assign}>
        <Select
          label={t('job.technician')}
          required
          value={userId}
          placeholder={t('common.none')}
          onChange={(e) => setUserId(e.target.value)}
          options={people.assignable.filter((u) => !job.assignments.some((a) => a.userId === u.id)).map((u) => [u.id, `${u.name}${why(u.id)}`])}
        />
        <SlotFields value={slot} onChange={setSlot} required />
      </ActionForm>
    </Dialog>
  );
}

/** Downloads through the API, because the file needs the session to be read. */
export async function saveFile(id: string, type: string, load: () => Promise<Blob>): Promise<void> {
  const url = URL.createObjectURL(await load());
  Object.assign(document.createElement('a'), { href: url, download: `${id}.${type.split('/')[1]}` }).click();
  URL.revokeObjectURL(url);
}
