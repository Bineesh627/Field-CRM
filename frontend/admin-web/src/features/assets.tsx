import type { Asset, Job } from '@core-field/shared-types';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { commands, useAsset, useAssets, useCustomer, useJobs, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import {
  ActionForm, Badge, Button, Card, Checkbox, DataTable, Dialog, ErrorNote, Field, FilterBar, Loaded, Ltr,
  PageHeader, Pager, Select,
} from '../ui/index.js';
import { useDebounced, useListState } from '../ui/list-state.js';
import { CustomerPicker, StatusBadge } from './shared.js';

export function AssetList() {
  const { t } = useI18n();
  const { can, formatDay } = useSession();
  const list = useListState({ sort: 'createdAt', order: 'desc' });
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const customerId = list.get('customerId');
  const assets = useAssets(list.params({ q: useDebounced(list.get('q')), customerId, includeArchived: list.get('archived') }));
  const opened = creating || list.get('new') === '1';
  return (
    <>
      <PageHeader title={t('nav.assets')} actions={can('asset.edit') && <Button onClick={() => setCreating(true)}>{t('asset.new')}</Button>} />
      <Card>
        <FilterBar>
          <Field label={t('asset.search')} type="search" value={list.get('q')} onChange={(e) => list.set({ q: e.target.value })} />
          <Checkbox label={t('common.showArchived')} checked={list.get('archived') === 'true'} onChange={(e) => list.set({ archived: e.target.checked ? 'true' : '' })} />
          {customerId && <Button variant="secondary" onClick={() => list.set({ customerId: '' })}>{t('common.all')}</Button>}
        </FilterBar>
        <Loaded query={assets}>
          {(page) => (
            <>
              <DataTable<Asset>
                caption={t('nav.assets')}
                rows={page.items}
                rowKey={(a) => a.id}
                sorting={list.sorting}
                empty={list.get('q') || customerId ? t('state.noMatches') : undefined}
                columns={[
                  { header: t('asset.code'), sort: 'code', cell: (a) => <Link to={`/assets/${a.id}`}><Ltr>{a.code}</Ltr></Link> },
                  { header: t('common.name'), sort: 'name', cell: (a) => <><bdi>{a.name}</bdi> {a.archived && <Badge>{t('common.archived')}</Badge>}</> },
                  can('customer.view') && { header: t('customer.pick'), cell: (a) => <Link to={`/customers/${a.customerId}`}><bdi>{a.customerName ?? t('lead.viewCustomer')}</bdi></Link> },
                  { header: t('asset.installed'), sort: 'installedOn', cell: (a) => (a.installedOn ? formatDay(a.installedOn) : '—') },
                ]}
              />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {opened && can('asset.edit') && (
        <AssetDialog customerId={customerId} onClose={() => { setCreating(false); list.set({ new: '' }); }} onSaved={(a) => void navigate(`/assets/${a.id}`)} />
      )}
    </>
  );
}

function AssetDialog({ asset, customerId, onClose, onSaved }: {
  asset?: Asset;
  customerId?: string;
  onClose: () => void;
  onSaved?: (asset: Asset) => void;
}) {
  const { t } = useI18n();
  const write = useWrite<Asset>(['assets']);
  const [form, setForm] = useState({
    customerId: asset?.customerId ?? customerId ?? '', name: asset?.name ?? '', code: asset?.code ?? '',
    locationId: asset?.locationId ?? '', installedOn: asset?.installedOn ?? '',
  });
  const [attributes, setAttributes] = useState<Array<[string, string]>>(() =>
    Object.entries((asset?.attributes ?? {}) as Record<string, unknown>).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  const customer = useCustomer(form.customerId || null);
  const set = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });

  async function save() {
    const original = (asset?.attributes ?? {}) as Record<string, unknown>;
    const values = Object.fromEntries(attributes.filter(([k]) => k.trim()).map(([k, v]) =>
      // A value that was not touched keeps its original type.
      [k.trim(), k in original && (typeof original[k] === 'string' ? original[k] : JSON.stringify(original[k])) === v ? original[k] : v]));
    const saved = await write.mutateAsync(asset
      ? commands.updateAsset(asset.id, {
          version: asset.version, name: form.name, code: form.code, locationId: form.locationId || null,
          installedOn: form.installedOn || null, attributes: values,
        })
      : commands.createAsset({
          customerId: form.customerId, name: form.name, attributes: values,
          ...(form.code ? { code: form.code } : {}),
          ...(form.locationId ? { locationId: form.locationId } : {}),
          ...(form.installedOn ? { installedOn: form.installedOn } : {}),
        }));
    // Opening the new record must not be undone by closing, which rewrites the list's address.
    if (onSaved) onSaved(saved);
    else onClose();
  }

  return (
    <Dialog title={t(asset ? 'common.edit' : 'asset.new')} onClose={onClose}>
      <ActionForm submit={t(asset ? 'common.save' : 'common.create')} onCancel={onClose} onSubmit={save}>
        {!asset && !customerId && <CustomerPicker value={form.customerId} onChange={(id) => set({ customerId: id, locationId: '' })} />}
        <Field label={t('common.name')} required maxLength={200} value={form.name} onChange={(e) => set({ name: e.target.value })} />
        <div className="pair">
          <Field label={t('asset.code')} hint={!asset && t('asset.codeHint')} required={Boolean(asset)} maxLength={60} value={form.code} onChange={(e) => set({ code: e.target.value })} />
          <Field label={t('asset.installed')} type="date" value={form.installedOn} onChange={(e) => set({ installedOn: e.target.value })} />
        </div>
        <Select label={t('asset.location')} value={form.locationId} placeholder={t('common.none')} onChange={(e) => set({ locationId: e.target.value })}
          options={(customer.data?.locations ?? []).map((l) => [l.id, l.label])} />
        <fieldset>
          <legend>{t('asset.attributes')}</legend>
          {attributes.map(([key, value], i) => (
            <div className="pair" key={i}>
              <Field label={t('asset.attribute')} value={key} onChange={(e) => setAttributes(attributes.map((a, j) => (j === i ? [e.target.value, a[1]] : a)))} />
              <Field label={t('asset.value')} value={value} onChange={(e) => setAttributes(attributes.map((a, j) => (j === i ? [a[0], e.target.value] : a)))} />
              <Button variant="link" onClick={() => setAttributes(attributes.filter((_, j) => j !== i))}>{t('common.remove')}</Button>
            </div>
          ))}
          <Button variant="secondary" onClick={() => setAttributes([...attributes, ['', '']])}>{t('common.add')}</Button>
        </fieldset>
      </ActionForm>
    </Dialog>
  );
}

export function AssetDetail() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const asset = useAsset(id);
  return (
    <Loaded query={asset}>
      {(data) => (
        <>
          <PageHeader title={<><bdi>{data.name}</bdi> <Ltr>{data.code}</Ltr></>} back={['/assets', t('nav.assets')]} />
          <AssetView asset={data} />
        </>
      )}
    </Loaded>
  );
}

function AssetView({ asset }: { asset: Asset }) {
  const { t } = useI18n();
  const { can, formatDay, formatDateTime } = useSession();
  const write = useWrite(['assets']);
  const [editing, setEditing] = useState(false);
  const jobs = useJobs({ assetId: asset.id, limit: 50 }, can('job.view'));
  return (
    <div className="columns">
      {can('job.view') && (
        <Card title={t('asset.history')}>
          <Loaded query={jobs}>
            {(page) => (
              <DataTable<Job> caption={t('asset.history')} rows={page.items} rowKey={(j) => j.id} columns={[
                { header: t('job.number'), cell: (j) => <Link to={`/jobs/${j.id}`}><Ltr>#{j.number}</Ltr></Link> },
                { header: t('job.schedule'), cell: (j) => (j.startsAt ? formatDateTime(j.startsAt) : t('job.unscheduled')) },
                { header: t('common.status'), cell: (j) => <StatusBadge job={j} /> },
              ]} />
            )}
          </Loaded>
        </Card>
      )}
      <Card title={t('customer.details')} actions={
        <>
          {can('asset.edit') && !asset.archived && <Button variant="secondary" onClick={() => setEditing(true)}>{t('common.edit')}</Button>}
          {can('asset.archive') && (
            <Button variant={asset.archived ? 'secondary' : 'danger'} onClick={() => write.mutate(commands.archiveAsset(asset.id, asset.version, !asset.archived))}>
              {t(asset.archived ? 'common.restore' : 'common.archive')}
            </Button>
          )}
        </>
      }>
        <ErrorNote error={write.error} />
        {asset.archived && <Badge>{t('common.archived')}</Badge>}
        <dl className="facts">
          {can('customer.view') && (<><dt>{t('customer.pick')}</dt><dd><Link to={`/customers/${asset.customerId}`}><bdi>{asset.customerName ?? t('lead.viewCustomer')}</bdi></Link></dd></>)}
          <dt>{t('asset.installed')}</dt><dd>{asset.installedOn ? formatDay(asset.installedOn) : '—'}</dd>
          {Object.entries((asset.attributes ?? {}) as Record<string, unknown>).map(([key, value]) => (
            <div key={key} style={{ display: 'contents' }}>
              <dt dir="auto">{key}</dt><dd dir="auto">{typeof value === 'string' ? value : JSON.stringify(value)}</dd>
            </div>
          ))}
        </dl>
      </Card>
      {editing && <AssetDialog asset={asset} onClose={() => setEditing(false)} />}
    </div>
  );
}
