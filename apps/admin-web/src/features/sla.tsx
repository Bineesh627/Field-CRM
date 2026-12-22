/** Promised times: the clocks that are running, the policies behind them and the working hours. */
import { type BusinessCalendar, type JobSla, type SlaPolicy, STAFF_ROLES } from '@core-field/shared-types';
import { PRIORITIES, type Priority, type SlaStatus, SLA_TARGETS, type SlaTarget } from '@core-field/validation';
import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { commands, useJobSla, useSlaCalendar, useSlaJobs, useSlaPolicies, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import {
  ActionForm, Badge, Button, Card, Checkbox, DataTable, Dialog, Field, FilterBar, Loaded, Ltr, PageHeader, Pager, Select, Tabs,
} from '../ui/index.js';
import { useListState } from '../ui/list-state.js';
import { usePeople } from './shared.js';

const TONES: Record<SlaStatus, string> = { active: 'pending', paused: 'high', met: 'ok', breached: 'danger', cancelled: 'neutral' };

function SlaTabs() {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const tab = (to: string, key: 'sla.clocks' | 'sla.policies' | 'sla.hours') => ({ to, label: t(key), current: pathname === to });
  return <Tabs label={t('nav.sla')} tabs={[tab('/sla', 'sla.clocks'), tab('/sla/policies', 'sla.policies'), tab('/sla/hours', 'sla.hours')]} />;
}

function useDuration() {
  const { t } = useI18n();
  return (minutes: number) => (minutes % 1440 === 0 && minutes > 0 ? t('sla.days', { n: minutes / 1440 })
    : minutes % 60 === 0 && minutes > 0 ? t('sla.hoursCount', { n: minutes / 60 }) : t('sla.minutes', { n: minutes }));
}

/** When a target falls due, and whether it was kept. */
function Target({ due, done, breached }: { due: string; done: string | null; breached: string | null }) {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  return (
    <>
      {formatDateTime(due)}{' '}
      {breached ? <Badge tone="danger">{t('sla.missed')}</Badge> : done ? <Badge tone="ok">{t('sla.kept')}</Badge> : null}
    </>
  );
}

export function SlaClocks() {
  const { t } = useI18n();
  const list = useListState({ sort: '', order: 'asc' });
  const { limit, cursor } = list.params();
  const clocks = useSlaJobs({ status: list.get('status'), breached: list.get('breached'), limit, cursor });
  return (
    <>
      <PageHeader title={t('nav.sla')} />
      <SlaTabs />
      <Card>
        <FilterBar>
          <Select label={t('common.status')} value={list.get('status')} placeholder={t('sla.running')} onChange={(e) => list.set({ status: e.target.value })}
            options={(['active', 'paused', 'met', 'breached', 'cancelled'] as const).map((s) => [s, t(`slaStatus.${s}`)])} />
          <Checkbox label={t('sla.missedOnly')} checked={list.get('breached') === 'true'} onChange={(e) => list.set({ breached: e.target.checked ? 'true' : '' })} />
        </FilterBar>
        <Loaded query={clocks}>
          {(page) => (
            <>
              <DataTable<JobSla> caption={t('sla.clocks')} rows={page.items} rowKey={(c) => c.jobId} columns={[
                { header: t('job.number'), cell: (c) => <Link to={`/jobs/${c.jobId}`}><Ltr>#{c.jobNumber}</Ltr></Link> },
                { header: t('job.priority'), cell: (c) => t(`priority.${c.priority}`) },
                { header: t('slaTarget.response'), cell: (c) => <Target due={c.responseDueAt} done={c.firstResponseAt} breached={c.responseBreachedAt} /> },
                { header: t('slaTarget.resolution'), cell: (c) => <Target due={c.resolutionDueAt} done={c.resolvedAt} breached={c.resolutionBreachedAt} /> },
                { header: t('common.status'), cell: (c) => <Badge tone={TONES[c.status]}>{t(`slaStatus.${c.status}`)}</Badge> },
              ]} />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
    </>
  );
}

export function JobSlaCard({ jobId }: { jobId: string }) {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const duration = useDuration();
  const query = useJobSla(jobId);
  const sla = query.data?.sla;
  if (query.data && !sla) return null;
  return (
    <Card title={t('nav.sla')}>
      <Loaded query={query}>
        {() => sla && (
          <>
            <p><Badge tone={TONES[sla.status]}>{t(`slaStatus.${sla.status}`)}</Badge> <bdi>{sla.policyName}</bdi></p>
            <dl className="facts">
              <dt>{t('slaTarget.response')}</dt><dd><Target due={sla.responseDueAt} done={sla.firstResponseAt} breached={sla.responseBreachedAt} /></dd>
              <dt>{t('slaTarget.resolution')}</dt><dd><Target due={sla.resolutionDueAt} done={sla.resolvedAt} breached={sla.resolutionBreachedAt} /></dd>
              {sla.pausedMinutes > 0 && <><dt>{t('sla.onHold')}</dt><dd>{duration(sla.pausedMinutes)}</dd></>}
            </dl>
            {sla.escalations.length > 0 && (
              <ul className="plain">
                {sla.escalations.map((e) => <li key={`${e.target}${e.thresholdPercent}${e.at}`} className="hint">{formatDateTime(e.at)} · {t('sla.warned', { target: t(`slaTarget.${e.target}`), n: e.thresholdPercent })}</li>)}
              </ul>
            )}
          </>
        )}
      </Loaded>
    </Card>
  );
}

export function SlaPolicies() {
  const { t } = useI18n();
  const { can, roleName } = useSession();
  const duration = useDuration();
  const people = usePeople();
  const policies = useSlaPolicies();
  const [editing, setEditing] = useState<SlaPolicy | 'new' | null>(null);
  return (
    <>
      <PageHeader title={t('nav.sla')} actions={can('sla.manage') && <Button onClick={() => setEditing('new')}>{t('sla.newPolicy')}</Button>} />
      <SlaTabs />
      <Card title={t('sla.policies')}>
        <p className="hint">{t('sla.policyHint')}</p>
        <Loaded query={policies}>
          {(rows) => (
            <DataTable<SlaPolicy> caption={t('sla.policies')} rows={rows} rowKey={(p) => p.id} columns={[
              { header: t('common.name'), cell: (p) => <bdi>{p.name}</bdi> },
              { header: t('job.priority'), cell: (p) => t(`priority.${p.priority}`) },
              { header: t('slaTarget.response'), cell: (p) => duration(p.responseMinutes) },
              { header: t('slaTarget.resolution'), cell: (p) => duration(p.resolutionMinutes) },
              { header: t('sla.counts'), cell: (p) => t(p.businessHoursOnly ? 'sla.workingTime' : 'sla.allTime') },
              {
                header: t('sla.warnings'),
                cell: (p) => p.rules.filter((r) => r.active).map((r) => (
                  <div key={r.id}>{t(`slaTarget.${r.target}`)} <Ltr>{r.thresholdPercent}%</Ltr> → <bdi>{r.notifyRole ? roleName(r.notifyRole) : people.nameOf(r.notifyUserId)}</bdi></div>
                )),
              },
              { header: t('common.status'), cell: (p) => <Badge tone={p.active ? 'ok' : 'neutral'}>{t(p.active ? 'common.active' : 'common.inactive')}</Badge> },
              can('sla.manage') && { header: t('common.actions'), cell: (p) => <Button variant="link" aria-label={`${t('common.edit')} ${p.name}`} onClick={() => setEditing(p)}>{t('common.edit')}</Button> },
            ]} />
          )}
        </Loaded>
      </Card>
      {editing && <PolicyDialog policy={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function PolicyDialog({ policy, onClose }: { policy: SlaPolicy | null; onClose: () => void }) {
  const { t } = useI18n();
  const { roleName } = useSession();
  const people = usePeople();
  const write = useWrite<SlaPolicy>(['sla']);
  const [form, setForm] = useState({
    name: policy?.name ?? '', priority: policy?.priority ?? ('urgent'), response: String(policy?.responseMinutes ?? ''), resolution: String(policy?.resolutionMinutes ?? ''),
    businessHoursOnly: policy?.businessHoursOnly ?? false, active: policy?.active ?? true,
  });
  const [rules, setRules] = useState(() => (policy?.rules.filter((r) => r.active) ?? []).map((r) => ({
    key: r.id, target: r.target, percent: String(r.thresholdPercent), to: r.notifyRole ? `role:${r.notifyRole}` : `user:${r.notifyUserId}`,
  })));
  const set = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });
  const setRule = (key: string, changes: object) => setRules(rules.map((r) => (r.key === key ? { ...r, ...changes } : r)));
  return (
    <Dialog title={t(policy ? 'sla.editPolicy' : 'sla.newPolicy')} onClose={onClose}>
      <ActionForm submit={t('common.save')} onCancel={onClose} onSubmit={async () => {
        const body = {
          name: form.name.trim(), responseMinutes: Number(form.response), resolutionMinutes: Number(form.resolution), businessHoursOnly: form.businessHoursOnly,
          rules: rules.map((r) => ({
            target: r.target, thresholdPercent: Number(r.percent), ...(r.to.startsWith('role:') ? { notifyRole: r.to.slice(5) } : { notifyUserId: r.to.slice(5) }),
          })),
        };
        await write.mutateAsync(policy ? commands.updateSlaPolicy(policy.id, { ...body, active: form.active, version: policy.version }) : commands.createSlaPolicy({ ...body, priority: form.priority }));
        onClose();
      }}>
        <Field label={t('common.name')} required maxLength={100} value={form.name} onChange={(e) => set({ name: e.target.value })} />
        <div className="pair">
          <Select label={t('job.priority')} disabled={Boolean(policy)} value={form.priority} onChange={(e) => set({ priority: e.target.value as Priority })} options={PRIORITIES.map((p) => [p, t(`priority.${p}`)])} />
          <Field label={t('sla.responseMinutes')} type="number" required min={1} max={525600} value={form.response} onChange={(e) => set({ response: e.target.value })} />
          <Field label={t('sla.resolutionMinutes')} type="number" required min={1} max={525600} value={form.resolution} onChange={(e) => set({ resolution: e.target.value })} />
        </div>
        <Checkbox label={t('sla.onlyWorkingHours')} checked={form.businessHoursOnly} onChange={(e) => set({ businessHoursOnly: e.target.checked })} />
        {policy && <Checkbox label={t('common.active')} checked={form.active} onChange={(e) => set({ active: e.target.checked })} />}
        <h3>{t('sla.warnings')}</h3>
        <p className="hint">{t('sla.warningsHint')}</p>
        {rules.map((r, i) => (
          <fieldset key={r.key}>
            <legend>{t('sla.warning', { n: i + 1 })}</legend>
            <div className="pair">
              <Select label={t('sla.target')} value={r.target} onChange={(e) => setRule(r.key, { target: e.target.value as SlaTarget })} options={SLA_TARGETS.map((x) => [x, t(`slaTarget.${x}`)])} />
              <Field label={t('sla.percent')} type="number" required min={1} max={100} value={r.percent} onChange={(e) => setRule(r.key, { percent: e.target.value })} />
              <Select label={t('sla.notify')} required value={r.to} placeholder={t('common.none')} onChange={(e) => setRule(r.key, { to: e.target.value })}
                options={[...STAFF_ROLES.map((x) => [`role:${x}`, roleName(x)] as const), ...people.list.filter((u) => u.active).map((u) => [`user:${u.id}`, u.name] as const)]} />
            </div>
            <Button variant="link" onClick={() => setRules(rules.filter((x) => x.key !== r.key))}>{t('common.remove')}</Button>
          </fieldset>
        ))}
        {rules.length < 20 && <Button variant="secondary" onClick={() => setRules([...rules, { key: crypto.randomUUID(), target: 'resolution', percent: '80', to: 'role:supervisor' }])}>{t('sla.addWarning')}</Button>}
        {policy && <p className="hint">{t('sla.changeHint')}</p>}
      </ActionForm>
    </Dialog>
  );
}

export function SlaHours() {
  const { t } = useI18n();
  const calendar = useSlaCalendar();
  return (
    <>
      <PageHeader title={t('nav.sla')} />
      <SlaTabs />
      <Loaded query={calendar}>{(data) => <HoursForm calendar={data} />}</Loaded>
    </>
  );
}

const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
/** Closing at 00:00 means midnight at the end of the day. */
const minuteOf = (time: string, closing = false) => {
  const [hour, minute] = time.split(':').map(Number);
  return hour! * 60 + minute! || (closing ? 1440 : 0);
};

function HoursForm({ calendar }: { calendar: BusinessCalendar }) {
  const { t } = useI18n();
  const { can, formatDay } = useSession();
  const write = useWrite<BusinessCalendar>(['sla']);
  const editable = can('sla.manage');
  const [days, setDays] = useState(() => Array.from({ length: 7 }, (_, weekday) => {
    const found = calendar.hours.find((h) => h.weekday === weekday);
    return { weekday, open: Boolean(found), from: clock(found?.opensMinute ?? 480), to: clock((found?.closesMinute ?? 1020) % 1440) };
  }));
  const [holidays, setHolidays] = useState(calendar.holidays);
  const [saved, setSaved] = useState(false);
  const set = (weekday: number, changes: object) => { setSaved(false); setDays(days.map((d) => (d.weekday === weekday ? { ...d, ...changes } : d))); };
  const change = (next: BusinessCalendar['holidays']) => { setSaved(false); setHolidays(next); };
  // 4 January 1970 was a Sunday.
  // 1 January 2023 was a Sunday, so the seven days of that week have one digit each.
  const name = (weekday: number) => formatDay(`2023-01-0${1 + weekday}`, { weekday: 'long' });
  return (
    <Card title={t('sla.hours')}>
      <p className="hint">{t('dispatch.timezone', { zone: calendar.timezone })}</p>
      <ActionForm submit={t('common.save')} onSubmit={async () => {
        if (!editable) return;
        await write.mutateAsync(commands.setSlaCalendar({
          hours: days.filter((d) => d.open).map((d) => ({ weekday: d.weekday, opensMinute: minuteOf(d.from), closesMinute: minuteOf(d.to, true) })), holidays,
        }));
        setSaved(true);
      }}>
        <fieldset disabled={!editable}>
          <legend>{t('sla.week')}</legend>
          {days.map((d) => (
            <div key={d.weekday} className="pair">
              <Checkbox label={name(d.weekday)} checked={d.open} onChange={(e) => set(d.weekday, { open: e.target.checked })} />
              <Field label={t('sla.opens')} aria-label={`${t('sla.opens')} ${name(d.weekday)}`} type="time" required={d.open} disabled={!d.open} value={d.from} onChange={(e) => set(d.weekday, { from: e.target.value })} />
              <Field label={t('sla.closes')} aria-label={`${t('sla.closes')} ${name(d.weekday)}`} type="time" required={d.open} disabled={!d.open} value={d.to} onChange={(e) => set(d.weekday, { to: e.target.value })} />
            </div>
          ))}
        </fieldset>
        <fieldset disabled={!editable}>
          <legend>{t('sla.holidays')}</legend>
          {holidays.map((h, i) => (
            <div key={i} className="pair">
              <Field label={t('common.date')} type="date" required value={h.day} onChange={(e) => change(holidays.map((x, n) => (n === i ? { ...x, day: e.target.value } : x)))} />
              <Field label={t('common.name')} required maxLength={100} value={h.name} onChange={(e) => change(holidays.map((x, n) => (n === i ? { ...x, name: e.target.value } : x)))} />
              <Button variant="link" onClick={() => change(holidays.filter((_, n) => n !== i))}>{t('common.remove')}</Button>
            </div>
          ))}
          <Button variant="secondary" onClick={() => change([...holidays, { day: '', name: '' }])}>{t('sla.addHoliday')}</Button>
        </fieldset>
        <p className="hint">{t('sla.hoursHint')}</p>
      </ActionForm>
      {saved && <p className="alert ok" role="status">{t('state.saved')}</p>}
    </Card>
  );
}
