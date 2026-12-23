import type { Contract, ContractDetail as Detail, Job } from '@core-field/shared-types';
import { CONTRACT_STATES, type ContractState } from '@core-field/validation';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { commands, useAssets, useContract, useContracts, useJobTypes, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { addDays, today } from '../lib/time.js';
import {
  ActionForm, Badge, Button, Card, Checkbox, DataTable, Dialog, ErrorNote, Field, FilterBar, Loaded, Ltr, PageHeader, Pager, Select, TextArea,
} from '../ui/index.js';
import { useDebounced, useListState } from '../ui/list-state.js';
import { MONEY, plain, ReasonDialog, useMoney } from './commercial.js';
import { CustomerPicker, JobDialog } from './shared.js';

const TONES: Record<ContractState, string> = { upcoming: 'pending', active: 'ok', used_up: 'high', ended: 'neutral', cancelled: 'rejected' };
/** How far ahead "visits due" looks. */
const DUE_DAYS = 14;

const Visits = ({ contract }: { contract: Contract }) => <Ltr>{contract.visitsUsed} / {contract.visitsTotal}</Ltr>;

/** Creates the job for a visit: at once when the contract says what kind of job it is. */
function VisitButton({ contract, assetId }: { contract: Contract; assetId?: string | undefined }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const write = useWrite<Job>(['jobs', 'contracts']);
  const [asking, setAsking] = useState(false);
  const created = (job: Job) => void navigate(`/jobs/${job.id}`);
  return (
    <>
      <Button variant="secondary" disabled={write.isPending} aria-label={`${t('contract.createVisit')} #${contract.number}`} onClick={() => {
        if (!contract.jobTypeId) return setAsking(true);
        write.mutate(commands.createJob({
          customerId: contract.customerId, jobTypeId: contract.jobTypeId, contractId: contract.id, description: contract.name, ...(assetId ? { assetId } : {}),
        }), { onSuccess: created });
      }}>{t('contract.createVisit')}</Button>
      <ErrorNote error={write.error} />
      {asking && <JobDialog customer={[contract.customerId, contract.customerName]} contractId={contract.id} onClose={() => setAsking(false)} onSaved={created} />}
    </>
  );
}

export function ContractList() {
  const { t } = useI18n();
  const { can, zone, formatDay } = useSession();
  const navigate = useNavigate();
  const list = useListState({ sort: '', order: 'desc' });
  const { limit, cursor } = list.params();
  const due = list.get('due') === 'true';
  const contracts = useContracts({
    q: useDebounced(list.get('q')), state: due ? '' : list.get('state'), dueBy: due ? addDays(today(zone), DUE_DAYS) : '', limit, cursor,
  });
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader title={t('nav.contracts')} actions={can('contract.edit') && <Button onClick={() => setCreating(true)}>{t('contract.new')}</Button>} />
      <Card>
        <FilterBar>
          <Field label={t('doc.search')} type="search" value={list.get('q')} onChange={(e) => list.set({ q: e.target.value })} />
          <Select label={t('common.status')} disabled={due} value={due ? '' : list.get('state')} placeholder={t('common.all')} onChange={(e) => list.set({ state: e.target.value })}
            options={CONTRACT_STATES.map((s) => [s, t(`contractState.${s}`)])} />
          <Checkbox label={t('contract.dueOnly', { n: DUE_DAYS })} checked={due} onChange={(e) => list.set({ due: e.target.checked ? 'true' : '' })} />
        </FilterBar>
        <Loaded query={contracts}>
          {(page) => (
            <>
              <DataTable<Contract> caption={t('nav.contracts')} rows={page.items} rowKey={(c) => c.id} empty={due ? t('contract.nothingDue') : undefined} columns={[
                { header: t('contract.number'), cell: (c) => <Link to={`/contracts/${c.id}`}><Ltr>#{c.number}</Ltr> <bdi>{c.name}</bdi></Link> },
                { header: t('customer.pick'), cell: (c) => <bdi>{c.customerName}</bdi> },
                { header: t('contract.visits'), cell: (c) => <Visits contract={c} /> },
                { header: t('contract.nextVisit'), cell: (c) => (c.nextVisitOn ? formatDay(c.nextVisitOn) : '—') },
                { header: t('contract.ends'), cell: (c) => formatDay(c.endsOn) },
                { header: t('common.status'), cell: (c) => <Badge tone={TONES[c.state]}>{t(`contractState.${c.state}`)}</Badge> },
                due && can('job.create') && { header: t('common.actions'), cell: (c) => <VisitButton contract={c} /> },
              ]} />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {creating && <ContractDialog onClose={() => setCreating(false)} onSaved={(id) => void navigate(`/contracts/${id}`)} />}
    </>
  );
}

export function ContractDetail() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const contract = useContract(id);
  return (
    <Loaded query={contract}>
      {(data) => (
        <>
          <PageHeader title={<>{t('contract.numbered', { n: data.number })} <bdi>{data.name}</bdi></>} back={['/contracts', t('nav.contracts')]} />
          <ContractView contract={data} />
        </>
      )}
    </Loaded>
  );
}

function ContractView({ contract }: { contract: Detail }) {
  const { t } = useI18n();
  const { can, formatDay, formatDateTime } = useSession();
  const money = useMoney();
  const navigate = useNavigate();
  const write = useWrite(['contracts']);
  const [open, setOpen] = useState<'edit' | 'renew' | 'cancel' | null>(null);
  const running = contract.state === 'active' || contract.state === 'upcoming' || contract.state === 'used_up';
  return (
    <div className="columns">
      <div>
        <Card title={t('contract.jobs')} actions={(contract.state === 'active' || contract.state === 'upcoming') && can('job.create') && (
          <VisitButton contract={contract} assetId={contract.assets.length === 1 ? contract.assets[0]!.id : undefined} />
        )}>
          <p className="hint">{t('contract.visitHint')}</p>
          <DataTable caption={t('contract.jobs')} rows={contract.jobs} rowKey={(j) => j.id} columns={[
            { header: t('job.number'), cell: (j) => <Link to={`/jobs/${j.id}`}><Ltr>#{j.number}</Ltr></Link> },
            { header: t('job.schedule'), cell: (j) => (j.startsAt ? formatDateTime(j.startsAt) : t('job.unscheduled')) },
            { header: t('common.status'), cell: (j) => <bdi>{j.statusLabel}</bdi> },
            { header: t('contract.visitUsed'), cell: (j) => (j.visitUsedOn ? formatDay(j.visitUsedOn) : '—') },
          ]} />
        </Card>
        <Card title={t('nav.assets')}>
          {!contract.assets.length && <p className="state">{t('contract.allAssets')}</p>}
          <ul className="plain">{contract.assets.map((a) => <li key={a.id}><Link to={`/assets/${a.id}`}><Ltr>{a.code}</Ltr> <bdi>{a.name}</bdi></Link></li>)}</ul>
        </Card>
      </div>
      <Card title={t('customer.details')}>
        <p><Badge tone={TONES[contract.state]}>{t(`contractState.${contract.state}`)}</Badge></p>
        <dl className="facts">
          <dt>{t('customer.pick')}</dt><dd><Link to={`/customers/${contract.customerId}`}><bdi>{contract.customerName}</bdi></Link></dd>
          <dt>{t('contract.period')}</dt><dd>{formatDay(contract.startsOn)} – {formatDay(contract.endsOn)}</dd>
          <dt>{t('contract.visits')}</dt><dd><Visits contract={contract} /></dd>
          <dt>{t('contract.nextVisit')}</dt><dd>{contract.nextVisitOn ? formatDay(contract.nextVisitOn) : '—'}</dd>
          <dt>{t('contract.interval')}</dt><dd>{contract.visitIntervalDays ? t('contract.everyDays', { n: contract.visitIntervalDays }) : '—'}</dd>
          <dt>{t('contract.price')}</dt><dd>{contract.price ? <Ltr>{money(contract.price, contract.currency)}</Ltr> : '—'}</dd>
          {contract.renewsContractId && <><dt>{t('contract.renews')}</dt><dd><Link to={`/contracts/${contract.renewsContractId}`}>{t('common.open')}</Link></dd></>}
          <dt>{t('common.notes')}</dt><dd dir="auto">{contract.notes ?? '—'}</dd>
          {contract.cancellationReason && <><dt>{t('common.reason')}</dt><dd dir="auto">{contract.cancellationReason}</dd></>}
        </dl>
        {can('contract.edit') && (
          <div className="form-actions">
            {running && <Button variant="secondary" onClick={() => setOpen('edit')}>{t('common.edit')}</Button>}
            {contract.state !== 'cancelled' && <Button variant="secondary" onClick={() => setOpen('renew')}>{t('contract.renew')}</Button>}
            {running && <Button variant="danger" onClick={() => setOpen('cancel')}>{t('contract.cancel')}</Button>}
          </div>
        )}
      </Card>
      {open === 'edit' && <ContractDialog contract={contract} onClose={() => setOpen(null)} />}
      {open === 'renew' && <ContractDialog contract={contract} renew onClose={() => setOpen(null)} onSaved={(id) => void navigate(`/contracts/${id}`)} />}
      {open === 'cancel' && (
        <ReasonDialog title={t('contract.cancel')} hint={t('contract.cancelHint')} label={t('common.reason')} submit={t('contract.cancel')} onClose={() => setOpen(null)}
          onSubmit={(reason) => write.mutateAsync(commands.cancelContract(contract.id, { version: contract.version, reason }))} />
      )}
    </div>
  );
}

function ContractDialog({ contract, renew, onClose, onSaved }: { contract?: Detail; renew?: boolean; onClose: () => void; onSaved?: (id: string) => void }) {
  const { t } = useI18n();
  const types = useJobTypes();
  const write = useWrite<Detail>(['contracts']);
  const editing = contract && !renew;
  const [form, setForm] = useState(() => {
    // A renewal starts the day after and lasts as long as the one before.
    const starts = contract ? (renew ? addDays(contract.endsOn, 1) : contract.startsOn) : '';
    const length = contract ? (Date.parse(contract.endsOn) - Date.parse(contract.startsOn)) / 86_400_000 : 0;
    return {
      customerId: contract?.customerId ?? '', name: contract?.name ?? '', jobTypeId: contract?.jobTypeId ?? '', startsOn: starts,
      endsOn: contract ? (renew ? addDays(starts, length) : contract.endsOn) : '', visitsTotal: String(contract?.visitsTotal ?? ''),
      nextVisitOn: (renew ? '' : contract?.nextVisitOn) ?? '', visitIntervalDays: String(contract?.visitIntervalDays ?? ''),
      price: contract?.price ? plain(contract.price) : '', notes: contract?.notes ?? '', assetIds: contract?.assets.map((a) => a.id) ?? [],
    };
  });
  const set = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });
  const assets = useAssets({ customerId: form.customerId, limit: 100 }, Boolean(form.customerId));
  async function save() {
    const body = {
      name: form.name.trim(), jobTypeId: form.jobTypeId || null, endsOn: form.endsOn, visitsTotal: Number(form.visitsTotal), nextVisitOn: form.nextVisitOn || null,
      visitIntervalDays: form.visitIntervalDays ? Number(form.visitIntervalDays) : null, price: form.price || null, notes: form.notes.trim() || null, assetIds: form.assetIds,
    };
    const saved = await write.mutateAsync(editing
      ? commands.updateContract(contract.id, { ...body, version: contract.version })
      : commands.createContract({ ...body, customerId: form.customerId, startsOn: form.startsOn, ...(contract ? { renewsContractId: contract.id } : {}) }));
    onClose();
    onSaved?.(saved.id);
  }
  return (
    <Dialog title={t(editing ? 'contract.edit' : renew ? 'contract.renew' : 'contract.new')} onClose={onClose}>
      <ActionForm submit={t('common.save')} onCancel={onClose} onSubmit={save}>
        {contract ? <p><strong><bdi>{contract.customerName}</bdi></strong></p> : <CustomerPicker value={form.customerId} onChange={(customerId) => set({ customerId, assetIds: [] })} />}
        <Field label={t('common.name')} required maxLength={200} value={form.name} onChange={(e) => set({ name: e.target.value })} />
        <Select label={t('job.type')} hint={t('contract.typeHint')} value={form.jobTypeId} placeholder={t('contract.askEachTime')} onChange={(e) => set({ jobTypeId: e.target.value })}
          options={(types.data ?? []).filter((x) => x.active || x.id === form.jobTypeId).map((x) => [x.id, x.name])} />
        <div className="pair">
          <Field label={t('contract.starts')} type="date" required disabled={Boolean(editing)} value={form.startsOn} onChange={(e) => set({ startsOn: e.target.value })} />
          <Field label={t('contract.ends')} type="date" required min={form.startsOn} value={form.endsOn} onChange={(e) => set({ endsOn: e.target.value })} />
          <Field label={t('contract.visitsTotal')} type="number" required min={1} max={10000} value={form.visitsTotal} onChange={(e) => set({ visitsTotal: e.target.value })} />
          <Field label={t('contract.nextVisit')} type="date" value={form.nextVisitOn} onChange={(e) => set({ nextVisitOn: e.target.value })} />
          <Field label={t('contract.intervalDays')} type="number" min={1} max={3660} value={form.visitIntervalDays} onChange={(e) => set({ visitIntervalDays: e.target.value })} />
          <Field label={t('contract.price')} dir="ltr" inputMode="decimal" pattern={MONEY} value={form.price} onChange={(e) => set({ price: e.target.value })} />
        </div>
        {Boolean(assets.data?.items.length) && (
          <fieldset>
            <legend>{t('contract.covers')}</legend>
            {assets.data!.items.map((a) => (
              <Checkbox key={a.id} label={<><Ltr>{a.code}</Ltr> <bdi>{a.name}</bdi></>} checked={form.assetIds.includes(a.id)}
                onChange={(e) => set({ assetIds: e.target.checked ? [...form.assetIds, a.id] : form.assetIds.filter((x) => x !== a.id) })} />
            ))}
          </fieldset>
        )}
        <TextArea label={t('common.notes')} maxLength={4000} value={form.notes} onChange={(e) => set({ notes: e.target.value })} />
      </ActionForm>
    </Dialog>
  );
}
