import type { Lead } from '@core-field/shared-types';
import { LEAD_STATUSES, LOGGABLE_ACTIVITIES, PRIORITIES, SETTABLE_STATUSES } from '@core-field/validation';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiFailure } from '../api/client.js';
import { commands, useJobTypes, useLead, useLeadActivities, useLeads, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { dayOf, instant, timeOf } from '../lib/time.js';
import {
  ActionForm, Badge, Button, Card, Checkbox, DataTable, Dialog, ErrorNote, Field, FilterBar, Loaded, Ltr,
  PageHeader, Pager, Select, TextArea,
} from '../ui/index.js';
import { useDebounced, useListState } from '../ui/list-state.js';
import { SuggestionsCard } from './ai.js';
import { CustomerPicker, emptySlot, instantsOf, SlotFields, usePeople } from './shared.js';

export function LeadList() {
  const { t, label } = useI18n();
  const { can, formatDateTime, formatDate } = useSession();
  const list = useListState({ sort: 'createdAt', order: 'desc' });
  const people = usePeople();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const leads = useLeads(list.params({ q: useDebounced(list.get('q')), status: list.get('status') }));
  return (
    <>
      <PageHeader title={t('nav.leads')} actions={can('lead.edit') && <Button onClick={() => setCreating(true)}>{t('lead.new')}</Button>} />
      <Card>
        <FilterBar>
          <Field label={t('customer.search')} type="search" value={list.get('q')} onChange={(e) => list.set({ q: e.target.value })} />
          <Select label={t('common.status')} value={list.get('status')} placeholder={t('common.all')} onChange={(e) => list.set({ status: e.target.value })}
            options={LEAD_STATUSES.map((s) => [s, label('leadStatus', s)])} />
        </FilterBar>
        <Loaded query={leads}>
          {(page) => (
            <>
              <DataTable<Lead>
                caption={t('nav.leads')}
                rows={page.items}
                rowKey={(l) => l.id}
                sorting={list.sorting}
                empty={list.get('q') || list.get('status') ? t('state.noMatches') : undefined}
                columns={[
                  { header: t('common.name'), sort: 'name', cell: (l) => <Link to={`/leads/${l.id}`}><bdi>{l.name}</bdi></Link> },
                  { header: t('common.phone'), cell: (l) => <Ltr>{l.phone ?? '—'}</Ltr> },
                  { header: t('lead.service'), cell: (l) => <bdi>{l.service ?? '—'}</bdi> },
                  { header: t('common.status'), sort: 'status', cell: (l) => <Badge tone={l.status}>{t(`leadStatus.${l.status}`)}</Badge> },
                  { header: t('lead.followUp'), sort: 'nextFollowUpAt', cell: (l) => (l.nextFollowUpAt ? formatDateTime(l.nextFollowUpAt) : '—') },
                  can('user.view') && { header: t('lead.assignee'), cell: (l) => <bdi>{people.nameOf(l.assignedTo) ?? '—'}</bdi> },
                  { header: t('common.created'), sort: 'createdAt', cell: (l) => formatDate(l.createdAt) },
                ]}
              />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {creating && <LeadDialog onClose={() => setCreating(false)} onSaved={(lead) => void navigate(`/leads/${lead.id}`)} />}
    </>
  );
}

function LeadDialog({ lead, onClose, onSaved }: { lead?: Lead; onClose: () => void; onSaved?: (lead: Lead) => void }) {
  const { t, label } = useI18n();
  const write = useWrite<Lead>(['leads']);
  const [form, setForm] = useState({
    name: lead?.name ?? '', phone: lead?.phone ?? '', email: lead?.email ?? '', service: lead?.service ?? '',
    source: lead?.source ?? '', notes: lead?.notes ?? '', status: lead?.status ?? 'new', lostReason: lead?.lostReason ?? '',
  });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  async function save() {
    const { status, lostReason, ...details } = form;
    // A new record leaves blank fields out; an edit sends null to clear them.
    const values = Object.fromEntries(Object.entries(details).map(([k, v]) => [k, v.trim() || (lead ? null : undefined)]));
    const saved = await write.mutateAsync(
      lead
        ? commands.updateLead(lead.id, {
            ...values, version: lead.version,
            ...(status !== lead.status ? { status, ...(status === 'lost' ? { lostReason } : {}) } : {}),
          })
        : commands.createLead(values),
    );
    onSaved?.(saved);
    onClose();
  }

  return (
    <Dialog title={lead ? t('common.edit') : t('lead.new')} onClose={onClose}>
      <ActionForm submit={t(lead ? 'common.save' : 'common.create')} onCancel={onClose} onSubmit={save}>
        <Field label={t('common.name')} required maxLength={200} value={form.name} onChange={set('name')} />
        <div className="pair">
          <Field label={t('common.phone')} type="tel" value={form.phone} onChange={set('phone')} />
          <Field label={t('common.email')} type="email" value={form.email} onChange={set('email')} />
          <Field label={t('lead.service')} maxLength={200} value={form.service} onChange={set('service')} />
          <Field label={t('lead.source')} maxLength={100} value={form.source} onChange={set('source')} />
        </div>
        <TextArea label={t('common.notes')} maxLength={4000} value={form.notes} onChange={set('notes')} />
        {lead && (
          <Select label={t('common.status')} value={form.status} onChange={set('status')}
            options={SETTABLE_STATUSES.map((s) => [s, label('leadStatus', s)])} />
        )}
        {form.status === 'lost' && <Field label={t('lead.lostReason')} required maxLength={1000} value={form.lostReason} onChange={set('lostReason')} />}
      </ActionForm>
    </Dialog>
  );
}

export function LeadDetail() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const lead = useLead(id);
  return (
    <Loaded query={lead}>
      {(data) => (
        <>
          <PageHeader title={<bdi>{data.name}</bdi>} back={['/leads', t('nav.leads')]} />
          <LeadView lead={data} />
        </>
      )}
    </Loaded>
  );
}

function LeadView({ lead }: { lead: Lead }) {
  const { t, label } = useI18n();
  const { can, formatDateTime, zone } = useSession();
  const people = usePeople();
  const write = useWrite<Lead>(['leads']);
  const [dialog, setDialog] = useState<'edit' | 'convert' | null>(null);
  const [followUp, setFollowUp] = useState(() =>
    lead.nextFollowUpAt ? `${dayOf(lead.nextFollowUpAt, zone)}T${timeOf(lead.nextFollowUpAt, zone)}` : '');
  const [activity, setActivity] = useState({ type: 'called', note: '' });
  const timeline = useLeadActivities(lead.id);
  const open = lead.status !== 'converted' && lead.status !== 'lost';
  const editable = can('lead.edit') && lead.status !== 'converted';

  return (
    <div className="columns">
      <div>
        <Card title={t('customer.details')} actions={
          <>
            {editable && <Button variant="secondary" onClick={() => setDialog('edit')}>{t('common.edit')}</Button>}
            {can('lead.convert') && open && <Button onClick={() => setDialog('convert')}>{t('lead.convert')}</Button>}
          </>
        }>
          <dl className="facts">
            <dt>{t('common.status')}</dt><dd><Badge tone={lead.status}>{t(`leadStatus.${lead.status}`)}</Badge></dd>
            <dt>{t('common.phone')}</dt><dd><Ltr>{lead.phone ?? '—'}</Ltr></dd>
            <dt>{t('common.email')}</dt><dd><Ltr>{lead.email ?? '—'}</Ltr></dd>
            <dt>{t('lead.service')}</dt><dd dir="auto">{lead.service ?? '—'}</dd>
            <dt>{t('lead.source')}</dt><dd dir="auto">{lead.source ?? '—'}</dd>
            {lead.score !== null && <><dt>{t('lead.score')}</dt><dd>{t('ai.score', { n: lead.score })}</dd></>}
            <dt>{t('common.notes')}</dt><dd dir="auto">{lead.notes ?? '—'}</dd>
            {lead.lostReason && (<><dt>{t('common.reason')}</dt><dd dir="auto">{lead.lostReason}</dd></>)}
          </dl>
          {lead.status === 'converted' && (
            <p className="actions">
              {lead.customerId && <Link to={`/customers/${lead.customerId}`}>{t('lead.viewCustomer')}</Link>}
              {lead.jobId && <Link to={`/jobs/${lead.jobId}`}>{t('lead.viewJob')}</Link>}
            </p>
          )}
        </Card>
        <SuggestionsCard targetId={lead.id} kinds={['lead_score', 'lead_summary', 'follow_up']} open={open} />
        <Card title={t('lead.timeline')}>
          <Loaded query={timeline}>
            {(page) => (
              <ul className="plain">
                {page.items.map((entry) => {
                  const details = entry.details as { note?: string; reason?: string };
                  return (
                    <li key={entry.id}>
                      <strong>{label('activity', entry.type)}</strong>
                      <div className="hint">{formatDateTime(entry.occurredAt)} · <bdi>{people.nameOf(entry.actorId) ?? t('audit.system')}</bdi></div>
                      {(details.note ?? details.reason) && <div dir="auto">{details.note ?? details.reason}</div>}
                    </li>
                  );
                })}
              </ul>
            )}
          </Loaded>
        </Card>
      </div>
      {editable && (
        <div>
          {can('user.view') && (
            <Card title={t('lead.assignee')}>
              <Select label={t('lead.assignee')} value={lead.assignedTo ?? ''} placeholder={t('common.none')}
                onChange={(e) => write.mutate(commands.assignLead(lead.id, lead.version, e.target.value || null))}
                options={people.list.filter((u) => u.active).map((u) => [u.id, u.name])} />
              <ErrorNote error={write.error} />
            </Card>
          )}
          {lead.status !== 'lost' && (
            <Card title={t('lead.followUp')}>
              <ActionForm submit={t('lead.schedule')} onSubmit={() => {
                const [day, time] = followUp.split('T');
                return write.mutateAsync(commands.followUpLead(lead.id, lead.version, instant(day!, time!, zone)));
              }}>
                <Field label={t('lead.followUp')} type="datetime-local" required value={followUp} onChange={(e) => setFollowUp(e.target.value)} />
              </ActionForm>
              {lead.nextFollowUpAt && (
                <Button variant="link" onClick={() => { setFollowUp(''); write.mutate(commands.followUpLead(lead.id, lead.version, null)); }}>{t('lead.clear')}</Button>
              )}
            </Card>
          )}
          <Card title={t('lead.log')}>
            <ActionForm submit={t('lead.log')} onSubmit={async () => {
              await write.mutateAsync(commands.logLeadActivity(lead.id, { type: activity.type, ...(activity.note.trim() ? { note: activity.note } : {}) }));
              setActivity({ ...activity, note: '' });
            }}>
              <Select label={t('lead.activity')} value={activity.type} onChange={(e) => setActivity({ ...activity, type: e.target.value })}
                options={LOGGABLE_ACTIVITIES.map((a) => [a, label('activity', a)])} />
              <TextArea label={t('common.notes')} maxLength={2000} value={activity.note} onChange={(e) => setActivity({ ...activity, note: e.target.value })} />
            </ActionForm>
          </Card>
        </div>
      )}
      {dialog === 'edit' && <LeadDialog lead={lead} onClose={() => setDialog(null)} />}
      {dialog === 'convert' && <ConvertDialog lead={lead} onClose={() => setDialog(null)} />}
    </div>
  );
}

function ConvertDialog({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const { t, label } = useI18n();
  const { can, zone } = useSession();
  const types = useJobTypes();
  const write = useWrite(['leads', 'customers', 'jobs']);
  const [existing, setExisting] = useState(false);
  const [customerId, setCustomerId] = useState('');
  const [createNew, setCreateNew] = useState(false);
  const [withJob, setWithJob] = useState(false);
  const [job, setJob] = useState({ jobTypeId: '', priority: 'normal', description: lead.service ?? '' });
  const [slot, setSlot] = useState(emptySlot);

  async function convert() {
    await write.mutateAsync(commands.convertLead(lead.id, {
      version: lead.version,
      ...(existing ? { customerId } : createNew ? { createNew: true } : {}),
      ...(withJob ? {
        job: {
          jobTypeId: job.jobTypeId,
          priority: job.priority,
          ...(job.description.trim() ? { description: job.description } : {}),
          ...(instantsOf(slot, zone) ?? {}),
        },
      } : {}),
    }));
    onClose();
  }

  /** The server names the customers that share this phone or email. */
  const matches = (error: unknown) => {
    if (!(error instanceof ApiFailure) || error.code !== 'DUPLICATE_CUSTOMER') return null;
    const found = (error.details['matches'] as Array<{ id: string; name: string }> | undefined) ?? [];
    return (
      <div className="alert info">
        <div>
          <p>{t('lead.matches')}</p>
          <ul>{found.map((m) => <li key={m.id}><Link to={`/customers/${m.id}`}><bdi>{m.name}</bdi></Link></li>)}</ul>
          <Checkbox label={t('lead.createAnyway')} checked={createNew} onChange={(e) => setCreateNew(e.target.checked)} />
        </div>
      </div>
    );
  };

  return (
    <Dialog title={t('lead.convert')} onClose={onClose}>
      <ActionForm submit={t('lead.convert')} onCancel={onClose} onSubmit={convert} extra={matches}>
        {can('customer.view') && <Checkbox label={t('lead.useExisting')} checked={existing} onChange={(e) => setExisting(e.target.checked)} />}
        {existing && <CustomerPicker value={customerId} onChange={setCustomerId} />}
        {can('job.create') && <Checkbox label={t('lead.createJob')} checked={withJob} onChange={(e) => setWithJob(e.target.checked)} />}
        {withJob && (
          <>
            <Select label={t('job.type')} required value={job.jobTypeId} placeholder={t('common.none')} onChange={(e) => setJob({ ...job, jobTypeId: e.target.value })}
              options={(types.data ?? []).filter((x) => x.active).map((x) => [x.id, x.name])} />
            <Select label={t('job.priority')} value={job.priority} onChange={(e) => setJob({ ...job, priority: e.target.value })}
              options={PRIORITIES.map((p) => [p, label('priority', p)])} />
            <TextArea label={t('common.description')} value={job.description} onChange={(e) => setJob({ ...job, description: e.target.value })} />
            <SlotFields value={slot} onChange={setSlot} />
          </>
        )}
      </ActionForm>
    </Dialog>
  );
}
