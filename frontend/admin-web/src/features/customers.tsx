import type { Contact, Customer, CustomerDetail as Detail, CustomerLocation, Job } from '@core-field/shared-types';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiFailure } from '../api/client.js';
import { commands, useAssets, useCustomer, useCustomers, useJobs, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import {
  ActionForm, Badge, Button, Card, Checkbox, DataTable, Dialog, Empty, ErrorNote, Field, FilterBar, Loaded, Ltr,
  PageHeader, Pager, TextArea,
} from '../ui/index.js';
import { useDebounced, useListState } from '../ui/list-state.js';
import { SuggestionsCard } from './ai.js';
import { ConsentCard } from './consent.js';
import { MessageHistoryCard } from './messages.js';
import { ErasureCard } from './erasure.js';
import { PortalAccessCard } from './portal.js';
import { MoneyCard } from './quotations.js';
import { JobDialog, StatusBadge } from './shared.js';

export function CustomerList() {
  const { t } = useI18n();
  const { can, formatDate } = useSession();
  const list = useListState({ sort: 'createdAt', order: 'desc' });
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const customers = useCustomers(list.params({ q: useDebounced(list.get('q')), includeArchived: list.get('archived') }));
  return (
    <>
      <PageHeader title={t('nav.customers')}
        actions={can('customer.edit') && <Button onClick={() => setCreating(true)}>{t('customer.new')}</Button>} />
      <Card>
        <FilterBar>
          <Field label={t('customer.search')} type="search" value={list.get('q')} onChange={(e) => list.set({ q: e.target.value })} />
          <Checkbox label={t('common.showArchived')} checked={list.get('archived') === 'true'} onChange={(e) => list.set({ archived: e.target.checked ? 'true' : '' })} />
        </FilterBar>
        <Loaded query={customers}>
          {(page) => (
            <>
              <DataTable<Customer>
                caption={t('nav.customers')}
                rows={page.items}
                rowKey={(c) => c.id}
                sorting={list.sorting}
                empty={list.get('q') ? t('state.noMatches') : undefined}
                columns={[
                  { header: t('common.name'), sort: 'name', cell: (c) => <><Link to={`/customers/${c.id}`}><bdi>{c.name}</bdi></Link> {c.erased ? <Badge tone="danger">{t('erasure.erased')}</Badge> : c.archived && <Badge>{t('common.archived')}</Badge>}</> },
                  { header: t('common.phone'), cell: (c) => <Ltr>{c.phone ?? '—'}</Ltr> },
                  { header: t('common.email'), cell: (c) => <Ltr>{c.email ?? '—'}</Ltr> },
                  { header: t('common.address'), cell: (c) => <bdi>{c.address ?? '—'}</bdi> },
                  { header: t('common.created'), sort: 'createdAt', cell: (c) => formatDate(c.createdAt) },
                ]}
              />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {creating && <CustomerDialog onClose={() => setCreating(false)} onSaved={(c) => void navigate(`/customers/${c.id}`)} />}
    </>
  );
}

const coordinate = (value: string) => (value.trim() === '' ? null : Number(value));
/** Blank fields are left out when creating, and sent as null to clear them when editing. */
const fieldsToSend = (values: Record<string, unknown>, editing: boolean) =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v === '' || v === null ? (editing ? null : undefined) : v]));

function Position({ lat, lng, onChange }: { lat: string; lng: string; onChange: (next: { lat: string; lng: string }) => void }) {
  const { t } = useI18n();
  return (
    <div className="pair">
      <Field label={t('common.latitude')} type="number" step="any" min={-90} max={90} required={lng !== ''} value={lat} onChange={(e) => onChange({ lat: e.target.value, lng })} />
      <Field label={t('common.longitude')} type="number" step="any" min={-180} max={180} required={lat !== ''} value={lng} onChange={(e) => onChange({ lat, lng: e.target.value })} />
    </div>
  );
}

function CustomerDialog({ customer, onClose, onSaved }: { customer?: Customer; onClose: () => void; onSaved?: (c: Customer) => void }) {
  const { t } = useI18n();
  const write = useWrite<Customer>(['customers', 'jobs']);
  const [form, setForm] = useState({
    name: customer?.name ?? '', phone: customer?.phone ?? '', email: customer?.email ?? '',
    address: customer?.address ?? '', notes: customer?.notes ?? '',
    lat: customer?.lat?.toString() ?? '', lng: customer?.lng?.toString() ?? '',
  });
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  async function save() {
    const values = fieldsToSend({ ...form, lat: coordinate(form.lat), lng: coordinate(form.lng) }, Boolean(customer));
    const saved = await write.mutateAsync(
      customer
        ? commands.updateCustomer(customer.id, { ...values, version: customer.version })
        : commands.createCustomer({ ...values, ...(allowDuplicate ? { allowDuplicate: true } : {}) }),
    );
    onSaved?.(saved);
    onClose();
  }

  return (
    <Dialog title={customer ? t('common.edit') : t('customer.new')} onClose={onClose}>
      <ActionForm submit={t(customer ? 'common.save' : 'common.create')} onCancel={onClose} onSubmit={save}
        extra={(error) => error instanceof ApiFailure && error.code === 'DUPLICATE_CUSTOMER' && (
          <div className="alert info">
            <div>
              <ul>{(error.details['matches'] as Array<{ id: string; name: string }>).map((m) => <li key={m.id}><Link to={`/customers/${m.id}`}><bdi>{m.name}</bdi></Link></li>)}</ul>
              <Checkbox label={t('customer.createAnyway')} checked={allowDuplicate} onChange={(e) => setAllowDuplicate(e.target.checked)} />
            </div>
          </div>
        )}>
        <Field label={t('common.name')} required maxLength={200} value={form.name} onChange={set('name')} />
        <div className="pair">
          <Field label={t('common.phone')} type="tel" value={form.phone} onChange={set('phone')} />
          <Field label={t('common.email')} type="email" value={form.email} onChange={set('email')} />
        </div>
        <Field label={t('common.address')} maxLength={500} value={form.address} onChange={set('address')} />
        <Position lat={form.lat} lng={form.lng} onChange={(next) => setForm({ ...form, ...next })} />
        <TextArea label={t('common.notes')} maxLength={4000} value={form.notes} onChange={set('notes')} />
      </ActionForm>
    </Dialog>
  );
}

function ContactDialog({ customerId, contact, onClose }: { customerId: string; contact?: Contact; onClose: () => void }) {
  const { t } = useI18n();
  const write = useWrite(['customers']);
  const [form, setForm] = useState({
    name: contact?.name ?? '', title: contact?.title ?? '', phone: contact?.phone ?? '', email: contact?.email ?? '',
  });
  const [isPrimary, setPrimary] = useState(contact?.isPrimary ?? false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  return (
    <Dialog title={t(contact ? 'common.edit' : 'customer.addContact')} onClose={onClose}>
      <ActionForm submit={t('common.save')} onCancel={onClose} onSubmit={async () => {
        const values = { ...fieldsToSend(form, Boolean(contact)), isPrimary };
        await write.mutateAsync(contact
          ? commands.updateContact(customerId, contact.id, { ...values, version: contact.version })
          : commands.addContact(customerId, values));
        onClose();
      }}>
        <Field label={t('common.name')} required maxLength={200} value={form.name} onChange={set('name')} />
        <Field label={t('customer.contactTitle')} maxLength={100} value={form.title} onChange={set('title')} />
        <div className="pair">
          <Field label={t('common.phone')} type="tel" value={form.phone} onChange={set('phone')} />
          <Field label={t('common.email')} type="email" value={form.email} onChange={set('email')} />
        </div>
        <Checkbox label={t('customer.primary')} checked={isPrimary} onChange={(e) => setPrimary(e.target.checked)} />
      </ActionForm>
    </Dialog>
  );
}

function LocationDialog({ customerId, location, onClose }: { customerId: string; location?: CustomerLocation; onClose: () => void }) {
  const { t } = useI18n();
  const write = useWrite(['customers', 'jobs']);
  const [form, setForm] = useState({
    label: location?.label ?? '', address: location?.address ?? '',
    lat: location?.lat?.toString() ?? '', lng: location?.lng?.toString() ?? '',
  });
  const [isPrimary, setPrimary] = useState(location?.isPrimary ?? false);
  return (
    <Dialog title={t(location ? 'common.edit' : 'customer.addLocation')} onClose={onClose}>
      <ActionForm submit={t('common.save')} onCancel={onClose} onSubmit={async () => {
        const values = { ...fieldsToSend({ ...form, lat: coordinate(form.lat), lng: coordinate(form.lng) }, Boolean(location)), isPrimary };
        await write.mutateAsync(location
          ? commands.updateLocation(customerId, location.id, { ...values, version: location.version })
          : commands.addLocation(customerId, values));
        onClose();
      }}>
        <Field label={t('customer.label')} required maxLength={100} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
        <Field label={t('common.address')} required maxLength={500} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
        <Position lat={form.lat} lng={form.lng} onChange={(next) => setForm({ ...form, ...next })} />
        <Checkbox label={t('customer.primary')} checked={isPrimary} onChange={(e) => setPrimary(e.target.checked)} />
      </ActionForm>
    </Dialog>
  );
}

export function CustomerDetail() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const customer = useCustomer(id);
  return (
    <Loaded query={customer}>
      {(data) => (
        <>
          <PageHeader title={<bdi>{data.name}</bdi>} back={['/customers', t('nav.customers')]} />
          <CustomerView customer={data} />
        </>
      )}
    </Loaded>
  );
}

type Editing =
  | { kind: 'customer' } | { kind: 'job' }
  | { kind: 'contact'; contact?: Contact } | { kind: 'location'; location?: CustomerLocation };

function CustomerView({ customer }: { customer: Detail }) {
  const { t } = useI18n();
  const { can, formatDateTime } = useSession();
  const write = useWrite(['customers']);
  const [editing, setEditing] = useState<Editing | null>(null);
  const jobs = useJobs({ customerId: customer.id, limit: 20 }, can('job.view'));
  const assets = useAssets({ customerId: customer.id, limit: 50 }, can('asset.view'));
  const editable = can('customer.edit') && !customer.archived;
  const close = () => setEditing(null);
  const navigate = useNavigate();

  return (
    <div className="columns">
      <div>
        <Card title={t('customer.details')} actions={
          <>
            {editable && <Button variant="secondary" onClick={() => setEditing({ kind: 'customer' })}>{t('common.edit')}</Button>}
            {can('customer.archive') && !customer.erased && (
              <Button variant={customer.archived ? 'secondary' : 'danger'}
                onClick={() => write.mutate(commands.archiveCustomer(customer.id, customer.version, !customer.archived))}>
                {t(customer.archived ? 'common.restore' : 'common.archive')}
              </Button>
            )}
          </>
        }>
          <ErrorNote error={write.error} />
          {customer.erased ? <Badge tone="danger">{t('erasure.erased')}</Badge> : customer.archived && <Badge>{t('common.archived')}</Badge>}
          <dl className="facts">
            <dt>{t('common.phone')}</dt><dd><Ltr>{customer.phone ?? '—'}</Ltr></dd>
            <dt>{t('common.email')}</dt><dd><Ltr>{customer.email ?? '—'}</Ltr></dd>
            <dt>{t('common.address')}</dt><dd dir="auto">{customer.address ?? '—'}</dd>
            <dt>{t('common.notes')}</dt><dd dir="auto">{customer.notes ?? '—'}</dd>
          </dl>
        </Card>
        {can('job.view') && (
          <Card title={t('nav.jobs')} actions={can('job.create') && !customer.archived && <Button variant="secondary" onClick={() => setEditing({ kind: 'job' })}>{t('job.new')}</Button>}>
            <Loaded query={jobs}>
              {(page) => (
                <DataTable<Job> caption={t('nav.jobs')} rows={page.items} rowKey={(j) => j.id} columns={[
                  { header: t('job.number'), cell: (j) => <Link to={`/jobs/${j.id}`}><Ltr>#{j.number}</Ltr></Link> },
                  { header: t('job.schedule'), cell: (j) => (j.startsAt ? formatDateTime(j.startsAt) : t('job.unscheduled')) },
                  { header: t('common.status'), cell: (j) => <StatusBadge job={j} /> },
                ]} />
              )}
            </Loaded>
          </Card>
        )}
        <MoneyCard customer={[customer.id, customer.name]} archived={customer.archived} />
        {can('message.view') && <MessageHistoryCard customerId={customer.id} closed={customer.erased} />}
        <SuggestionsCard targetId={customer.id} kinds={['message_draft', 'service_recommendation']} open={!customer.archived} />
      </div>
      <div>
        {can('message.view') && !customer.erased && <ConsentCard who={{ customerId: customer.id }} />}
        {can('portal.manage') && !customer.erased && <PortalAccessCard customerId={customer.id} email={customer.email} archived={customer.archived} />}
        <Card title={t('customer.locations')} actions={editable && <Button variant="secondary" onClick={() => setEditing({ kind: 'location' })}>{t('customer.addLocation')}</Button>}>
          {!customer.locations.length && <Empty />}
          <ul className="plain">
            {customer.locations.map((l) => (
              <li key={l.id}>
                <div className="row">
                  <strong><bdi>{l.label}</bdi> {l.isPrimary && <Badge tone="ok">{t('customer.primary')}</Badge>}</strong>
                  {editable && (
                    <span>
                      <Button variant="link" aria-label={`${t('common.edit')} ${l.label}`} onClick={() => setEditing({ kind: 'location', location: l })}>{t('common.edit')}</Button>
                      <Button variant="link" aria-label={`${t('common.remove')} ${l.label}`} onClick={() => write.mutate(commands.updateLocation(customer.id, l.id, { version: l.version, archived: true }))}>{t('common.remove')}</Button>
                    </span>
                  )}
                </div>
                <div dir="auto">{l.address}</div>
              </li>
            ))}
          </ul>
        </Card>
        <Card title={t('customer.contacts')} actions={editable && <Button variant="secondary" onClick={() => setEditing({ kind: 'contact' })}>{t('customer.addContact')}</Button>}>
          {!customer.contacts.length && <Empty />}
          <ul className="plain">
            {customer.contacts.map((c) => (
              <li key={c.id}>
                <div className="row">
                  <strong><bdi>{c.name}</bdi> {c.isPrimary && <Badge tone="ok">{t('customer.primary')}</Badge>}</strong>
                  {editable && (
                    <span>
                      <Button variant="link" aria-label={`${t('common.edit')} ${c.name}`} onClick={() => setEditing({ kind: 'contact', contact: c })}>{t('common.edit')}</Button>
                      <Button variant="link" aria-label={`${t('common.remove')} ${c.name}`} onClick={() => write.mutate(commands.updateContact(customer.id, c.id, { version: c.version, archived: true }))}>{t('common.remove')}</Button>
                    </span>
                  )}
                </div>
                <div className="hint"><bdi>{c.title}</bdi> <Ltr>{c.phone}</Ltr> <Ltr>{c.email}</Ltr></div>
              </li>
            ))}
          </ul>
        </Card>
        {can('asset.view') && (
          <Card title={t('nav.assets')} actions={can('asset.edit') && !customer.archived && <Link to={`/assets?customerId=${customer.id}&new=1`}>{t('asset.new')}</Link>}>
            <Loaded query={assets}>
              {(page) => (page.items.length ? (
                <ul className="plain">
                  {page.items.map((a) => <li key={a.id}><Link to={`/assets/${a.id}`}><Ltr>{a.code}</Ltr> <bdi>{a.name}</bdi></Link></li>)}
                </ul>
              ) : <Empty />)}
            </Loaded>
          </Card>
        )}
        {can('customer.erase') && <ErasureCard customerId={customer.id} shownErased={customer.erased} />}
      </div>
      {editing?.kind === 'customer' && <CustomerDialog customer={customer} onClose={close} />}
      {editing?.kind === 'contact' && <ContactDialog customerId={customer.id} contact={editing.contact} onClose={close} />}
      {editing?.kind === 'location' && <LocationDialog customerId={customer.id} location={editing.location} onClose={close} />}
      {editing?.kind === 'job' && <JobDialog customer={[customer.id, customer.name]} onClose={close} onSaved={(j) => void navigate(`/jobs/${j.id}`)} />}
    </div>
  );
}
