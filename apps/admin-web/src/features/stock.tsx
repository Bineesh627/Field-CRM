/** Items, where they are, what moved, what is held back, and what is on order. */
import type {
  Item, PurchaseOrder, PurchaseOrderDetail as OrderDetail, StockLevel, StockLocation, StockMovement, StockReservation, StockUseHold,
} from '@core-field/shared-types';
import { MOVEMENT_REASONS, PURCHASE_ORDER_STATUSES, type PurchaseOrderStatus } from '@core-field/validation';
import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  commands, useActiveTaxRates, useItems, useOrder, useOrders, useReservations, useStockHolds, useStockLevels, useStockLocations,
  useStockMovements, useWrite,
} from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import {
  ActionForm, Badge, Button, Card, Checkbox, DataTable, Dialog, ErrorNote, Field, FilterBar, Loaded, Ltr, PageHeader, Pager, Select, Tabs, TextArea,
} from '../ui/index.js';
import { useDebounced, useListState } from '../ui/list-state.js';
import { ItemPicker, JobPicker, MONEY, plain, QUANTITY, ReasonDialog, useMoney } from './commercial.js';
import { usePeople } from './shared.js';

const STALE = ['items', 'stock'];
const Qty = ({ value, unit }: { value: string; unit?: string }) => <Ltr>{plain(value)}{unit ? ` ${unit}` : ''}</Ltr>;

function StockTabs() {
  const { t } = useI18n();
  const { can } = useSession();
  const { pathname } = useLocation();
  const tabs = [
    ['/stock', 'stock.items', true], ['/stock/levels', 'stock.levels', true], ['/stock/movements', 'stock.movements', true],
    ['/stock/reservations', 'stock.reservations', can('inventory.reserve')], ['/stock/orders', 'stock.orders', can('purchase_order.manage')],
    ['/stock/holds', 'stock.holds', can('inventory.edit')], ['/stock/places', 'stock.places', true],
  ] as const;
  return <Tabs label={t('nav.stock')} tabs={tabs.filter(([, , shown]) => shown).map(([to, key]) => ({ to, label: t(key), current: pathname === to }))} />;
}

export function ItemList() {
  const { t } = useI18n();
  const { can } = useSession();
  const money = useMoney();
  const list = useListState({ sort: '', order: 'asc' });
  const { limit, cursor } = list.params();
  const items = useItems({ q: useDebounced(list.get('q')), low: list.get('low'), archived: list.get('archived'), limit, cursor });
  const [editing, setEditing] = useState<Item | 'new' | null>(null);
  const [moving, setMoving] = useState(false);
  const mayMove = can('inventory.edit') || can('inventory.use') || can('inventory.return') || can('inventory.adjust');
  return (
    <>
      <PageHeader title={t('nav.stock')} actions={
        <>
          {can('inventory.edit') && <Button onClick={() => setEditing('new')}>{t('stock.newItem')}</Button>}
          {mayMove && <Button variant="secondary" onClick={() => setMoving(true)}>{t('stock.move')}</Button>}
        </>
      } />
      <StockTabs />
      <Card>
        <FilterBar>
          <Field label={t('stock.findItem')} type="search" value={list.get('q')} onChange={(e) => list.set({ q: e.target.value })} />
          <Checkbox label={t('stock.lowOnly')} checked={list.get('low') === 'true'} onChange={(e) => list.set({ low: e.target.checked ? 'true' : '' })} />
          <Checkbox label={t('common.showArchived')} checked={list.get('archived') === 'true'} onChange={(e) => list.set({ archived: e.target.checked ? 'true' : '' })} />
        </FilterBar>
        <Loaded query={items}>
          {(page) => (
            <>
              <DataTable<Item> caption={t('stock.items')} rows={page.items} rowKey={(i) => i.id} columns={[
                { header: t('stock.sku'), cell: (i) => <Ltr>{i.sku}</Ltr> },
                { header: t('common.name'), cell: (i) => <><bdi>{i.name}</bdi> {i.archivedAt && <Badge>{t('common.archived')}</Badge>}</> },
                {
                  header: t('stock.onHand'),
                  cell: (i) => <><Qty value={i.onHand} unit={i.unit} /> {Number(i.onHand) < Number(i.minQty) && <Badge tone="danger">{t('stock.low')}</Badge>}</>,
                },
                { header: t('stock.reserved'), cell: (i) => <Qty value={i.reserved} /> },
                { header: t('stock.available'), cell: (i) => <Qty value={i.available} /> },
                { header: t('stock.salePrice'), cell: (i) => (i.salePrice ? <Ltr>{money(i.salePrice, undefined, true)}</Ltr> : '—') },
                {
                  header: t('common.actions'),
                  cell: (i) => (
                    <div className="actions">
                      <Link to={`/stock/levels?itemId=${i.id}`} aria-label={`${t('stock.levels')} ${i.sku}`}>{t('stock.where')}</Link>
                      {can('inventory.edit') && <Button variant="link" aria-label={`${t('common.edit')} ${i.sku}`} onClick={() => setEditing(i)}>{t('common.edit')}</Button>}
                    </div>
                  ),
                },
              ]} />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {editing && <ItemDialog item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {moving && <MoveDialog onClose={() => setMoving(false)} />}
    </>
  );
}

function ItemDialog({ item, onClose }: { item: Item | null; onClose: () => void }) {
  const { t } = useI18n();
  const rates = useActiveTaxRates();
  const write = useWrite(STALE);
  const [form, setForm] = useState({
    sku: item?.sku ?? '', name: item?.name ?? '', unit: item?.unit ?? '', minQty: item ? plain(item.minQty) : '0',
    salePrice: item?.salePrice ? plain(item.salePrice) : '', taxRateId: item?.taxRateId ?? '',
  });
  const set = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });
  return (
    <Dialog title={t(item ? 'stock.editItem' : 'stock.newItem')} onClose={onClose}>
      <ActionForm submit={t('common.save')} onCancel={onClose} onSubmit={async () => {
        const body = {
          sku: form.sku.trim(), name: form.name.trim(), minQty: form.minQty || '0', salePrice: form.salePrice || null, taxRateId: form.taxRateId || null,
          ...(form.unit.trim() ? { unit: form.unit.trim() } : {}),
        };
        await write.mutateAsync(item ? commands.updateItem(item.id, { ...body, version: item.version }) : commands.createItem(body));
        onClose();
      }}>
        <div className="pair">
          <Field label={t('stock.sku')} dir="ltr" required maxLength={60} value={form.sku} onChange={(e) => set({ sku: e.target.value })} />
          <Field label={t('stock.unit')} hint={t('stock.unitHint')} maxLength={20} value={form.unit} onChange={(e) => set({ unit: e.target.value })} />
        </div>
        <Field label={t('common.name')} required maxLength={200} value={form.name} onChange={(e) => set({ name: e.target.value })} />
        <div className="pair">
          <Field label={t('stock.minQty')} hint={t('stock.minQtyHint')} dir="ltr" inputMode="decimal" pattern={QUANTITY} value={form.minQty} onChange={(e) => set({ minQty: e.target.value })} />
          <Field label={t('stock.salePrice')} dir="ltr" inputMode="decimal" pattern={MONEY} value={form.salePrice} onChange={(e) => set({ salePrice: e.target.value })} />
          <Select label={t('doc.tax')} value={form.taxRateId} placeholder={t('stock.taxOnDocument')} onChange={(e) => set({ taxRateId: e.target.value })}
            options={(rates.data ?? []).map((r) => [r.id, r.name])} />
        </div>
        {item && (
          <Button variant={item.archivedAt ? 'secondary' : 'danger'} disabled={write.isPending}
            onClick={() => write.mutate(commands.archiveItem(item.id, item.version, !item.archivedAt), { onSuccess: onClose })}>
            {t(item.archivedAt ? 'common.restore' : 'common.archive')}
          </Button>
        )}
      </ActionForm>
    </Dialog>
  );
}

type MoveKind = 'issue' | 'return' | 'use' | 'adjust';

/** One form for each way stock can move. The server refuses anything that would go below zero. */
export function MoveDialog({ jobId, onClose }: { jobId?: string; onClose: () => void }) {
  const { t } = useI18n();
  const { can } = useSession();
  const options = usePlaceOptions();
  const write = useWrite<{ held?: boolean }>([...STALE, 'jobs']);
  const kinds = jobId ? (['use'] as const) : (['issue', 'return', 'use', 'adjust'] as const).filter((k) =>
    can(k === 'issue' ? 'inventory.edit' : `inventory.${k}`));
  const [kind, setKind] = useState<MoveKind>(kinds[0]);
  const [form, setForm] = useState({ itemId: '', from: '', to: '', job: jobId ?? '', qty: '', note: '', direction: 'in' });
  const set = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });
  const transfer = kind === 'issue' || kind === 'return';
  async function save() {
    const base = { itemId: form.itemId, qty: form.qty, ...(form.note.trim() ? { note: form.note.trim() } : {}) };
    await write.mutateAsync(commands.moveStock(kind,
      transfer ? { ...base, fromLocationId: form.from, toLocationId: form.to }
        : kind === 'use' ? { ...base, locationId: form.from, jobId: form.job }
          : { ...base, locationId: form.from, direction: form.direction }));
    onClose();
  }
  return (
    <Dialog title={t(jobId ? 'stock.kind.use' : 'stock.move')} onClose={onClose}>
      <ActionForm submit={t('stock.record')} onCancel={onClose} onSubmit={save}>
        {kinds.length > 1 && <Select label={t('stock.kind')} value={kind} onChange={(e) => setKind(e.target.value as MoveKind)} options={kinds.map((k) => [k, t(`stock.kind.${k}`)])} />}
        <ItemPicker value={form.itemId} onChange={(itemId) => set({ itemId })} />
        <div className="pair">
          <Select label={t(transfer ? 'stock.from' : 'stock.place')} required value={form.from} placeholder={t('stock.choosePlace')} options={options} onChange={(e) => set({ from: e.target.value })} />
          {transfer && <Select label={t('stock.to')} required value={form.to} placeholder={t('stock.choosePlace')} options={options} onChange={(e) => set({ to: e.target.value })} />}
          {kind === 'adjust' && <Select label={t('stock.direction')} value={form.direction} onChange={(e) => set({ direction: e.target.value })} options={[['in', t('stock.found')], ['out', t('stock.lost')]]} />}
          <Field label={t('doc.quantity')} dir="ltr" inputMode="decimal" pattern={QUANTITY} required value={form.qty} onChange={(e) => set({ qty: e.target.value })} />
        </div>
        {kind === 'use' && !jobId && <JobPicker value={form.job} onChange={(job) => set({ job })} />}
        <TextArea label={t(kind === 'adjust' ? 'common.reason' : 'common.notes')} required={kind === 'adjust'} maxLength={500} value={form.note} onChange={(e) => set({ note: e.target.value })} />
      </ActionForm>
    </Dialog>
  );
}

function usePlaceOptions() {
  const places = useStockLocations();
  return (places.data ?? []).filter((p) => !p.archivedAt).map((p) => [p.id, p.name] as const);
}

export function LevelList() {
  const { t } = useI18n();
  const list = useListState({ sort: '', order: 'asc' });
  const { limit, cursor } = list.params();
  const levels = useStockLevels({ itemId: list.get('itemId'), locationId: list.get('locationId'), limit, cursor });
  const places = usePlaceOptions();
  return (
    <>
      <PageHeader title={t('nav.stock')} />
      <StockTabs />
      <Card title={t('stock.levels')}>
        <FilterBar>
          <Select label={t('stock.place')} value={list.get('locationId')} placeholder={t('common.all')} options={places} onChange={(e) => list.set({ locationId: e.target.value })} />
          {list.get('itemId') && <Button variant="secondary" onClick={() => list.set({ itemId: '' })}>{t('stock.allItems')}</Button>}
        </FilterBar>
        <Loaded query={levels}>
          {(page) => (
            <>
              <DataTable<StockLevel> caption={t('stock.levels')} rows={page.items} rowKey={(l) => `${l.itemId}${l.locationId}`} columns={[
                { header: t('stock.sku'), cell: (l) => <Ltr>{l.sku}</Ltr> },
                { header: t('common.name'), cell: (l) => <bdi>{l.itemName}</bdi> },
                { header: t('stock.place'), cell: (l) => <bdi>{l.locationName}</bdi> },
                { header: t('stock.onHand'), cell: (l) => <Qty value={l.onHand} unit={l.unit} /> },
                { header: t('stock.reserved'), cell: (l) => <Qty value={l.reserved} /> },
                { header: t('stock.available'), cell: (l) => <Qty value={l.available} /> },
              ]} />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
    </>
  );
}

export function MovementTable({ rows }: { rows: StockMovement[] }) {
  const { t } = useI18n();
  const { can, formatDateTime } = useSession();
  return (
    <DataTable<StockMovement> caption={t('stock.movements')} rows={rows} rowKey={(m) => m.id} columns={[
      { header: t('common.date'), cell: (m) => formatDateTime(m.at) },
      { header: t('stock.item'), cell: (m) => <><Ltr>{m.sku}</Ltr> <bdi>{m.itemName}</bdi></> },
      { header: t('stock.kind'), cell: (m) => t(`movement.${m.reason}`) },
      { header: t('doc.quantity'), cell: (m) => <Qty value={m.qty} unit={m.unit} /> },
      { header: t('stock.from'), cell: (m) => <bdi>{m.fromName ?? '—'}</bdi> },
      { header: t('stock.to'), cell: (m) => <bdi>{m.toName ?? '—'}</bdi> },
      { header: t('job.number'), cell: (m) => (m.jobId ? can('job.view') ? <Link to={`/jobs/${m.jobId}`}><Ltr>#{m.jobNumber}</Ltr></Link> : <Ltr>#{m.jobNumber}</Ltr> : '—') },
      { header: t('audit.by'), cell: (m) => <><bdi>{m.actorName}</bdi>{m.note && <div className="hint" dir="auto">{m.note}</div>}</> },
    ]} />
  );
}

export function MovementList() {
  const { t } = useI18n();
  const list = useListState({ sort: '', order: 'desc' });
  const { limit, cursor } = list.params();
  const movements = useStockMovements({ reason: list.get('reason'), locationId: list.get('locationId'), limit, cursor });
  const places = usePlaceOptions();
  return (
    <>
      <PageHeader title={t('nav.stock')} />
      <StockTabs />
      <Card title={t('stock.movements')}>
        <FilterBar>
          <Select label={t('stock.kind')} value={list.get('reason')} placeholder={t('common.all')} onChange={(e) => list.set({ reason: e.target.value })} options={MOVEMENT_REASONS.map((r) => [r, t(`movement.${r}`)])} />
          <Select label={t('stock.place')} value={list.get('locationId')} placeholder={t('common.all')} options={places} onChange={(e) => list.set({ locationId: e.target.value })} />
        </FilterBar>
        <Loaded query={movements}>{(page) => <><MovementTable rows={page.items} /><Pager {...list.pager(page.nextCursor)} /></>}</Loaded>
      </Card>
    </>
  );
}

export function ReservationList() {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const list = useListState({ sort: '', order: 'desc' });
  const { limit, cursor } = list.params();
  const active = list.get('ended') !== 'true';
  const rows = useReservations({ active, limit, cursor });
  const write = useWrite(STALE);
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader title={t('nav.stock')} actions={<Button onClick={() => setCreating(true)}>{t('stock.reserve')}</Button>} />
      <StockTabs />
      <Card title={t('stock.reservations')}>
        <FilterBar><Checkbox label={t('stock.showEnded')} checked={!active} onChange={(e) => list.set({ ended: e.target.checked ? 'true' : '' })} /></FilterBar>
        <ErrorNote error={write.error} />
        <Loaded query={rows}>
          {(page) => (
            <>
              <DataTable<StockReservation> caption={t('stock.reservations')} rows={page.items} rowKey={(r) => r.id} columns={[
                { header: t('stock.item'), cell: (r) => <><Ltr>{r.sku}</Ltr> <bdi>{r.itemName}</bdi></> },
                { header: t('doc.quantity'), cell: (r) => <Qty value={r.qty} unit={r.unit} /> },
                { header: t('stock.place'), cell: (r) => <bdi>{r.locationName}</bdi> },
                { header: t('job.number'), cell: (r) => <Link to={`/jobs/${r.jobId}`}><Ltr>#{r.jobNumber}</Ltr></Link> },
                { header: t('stock.until'), cell: (r) => (r.expiresAt ? formatDateTime(r.expiresAt) : t('stock.untilJobEnds')) },
                { header: t('common.status'), cell: (r) => <Badge tone={r.status === 'reserved' ? 'pending' : 'neutral'}>{t(`reservation.${r.status}`)}</Badge> },
                {
                  header: t('common.actions'),
                  cell: (r) => r.status === 'reserved' && (
                    <Button variant="link" disabled={write.isPending} aria-label={`${t('stock.release')} ${r.sku} #${r.jobNumber}`} onClick={() => write.mutate(commands.releaseReservation(r.id))}>{t('stock.release')}</Button>
                  ),
                },
              ]} />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {creating && <ReserveDialog onClose={() => setCreating(false)} />}
    </>
  );
}

export function ReserveDialog({ jobId, onClose }: { jobId?: string; onClose: () => void }) {
  const { t } = useI18n();
  const places = usePlaceOptions();
  const write = useWrite(STALE);
  const [form, setForm] = useState({ itemId: '', locationId: '', job: jobId ?? '', qty: '' });
  const set = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });
  return (
    <Dialog title={t('stock.reserve')} onClose={onClose}>
      <ActionForm submit={t('stock.reserve')} onCancel={onClose} onSubmit={async () => {
        await write.mutateAsync(commands.reserveStock({ itemId: form.itemId, locationId: form.locationId, jobId: form.job, qty: form.qty }));
        onClose();
      }}>
        <p>{t('stock.reserveHint')}</p>
        <ItemPicker value={form.itemId} onChange={(itemId) => set({ itemId })} />
        <div className="pair">
          <Select label={t('stock.place')} required value={form.locationId} placeholder={t('stock.choosePlace')} options={places} onChange={(e) => set({ locationId: e.target.value })} />
          <Field label={t('doc.quantity')} dir="ltr" inputMode="decimal" pattern={QUANTITY} required value={form.qty} onChange={(e) => set({ qty: e.target.value })} />
        </div>
        {!jobId && <JobPicker value={form.job} onChange={(job) => set({ job })} />}
      </ActionForm>
    </Dialog>
  );
}

export function HoldList() {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const list = useListState({ sort: '', order: 'desc' });
  const { limit, cursor } = list.params();
  const open = list.get('all') !== 'true';
  const holds = useStockHolds({ open, limit, cursor });
  const write = useWrite(STALE);
  const [rejecting, setRejecting] = useState<StockUseHold | null>(null);
  return (
    <>
      <PageHeader title={t('nav.stock')} />
      <StockTabs />
      <Card title={t('stock.holds')}>
        <p>{t('stock.holdsHint')}</p>
        <FilterBar><Checkbox label={t('stock.showDecided')} checked={!open} onChange={(e) => list.set({ all: e.target.checked ? 'true' : '' })} /></FilterBar>
        <ErrorNote error={write.error} />
        <Loaded query={holds}>
          {(page) => (
            <>
              <DataTable<StockUseHold> caption={t('stock.holds')} rows={page.items} rowKey={(h) => h.id} columns={[
                { header: t('common.date'), cell: (h) => formatDateTime(h.usedAt) },
                { header: t('stock.item'), cell: (h) => <><Ltr>{h.sku}</Ltr> <bdi>{h.itemName}</bdi></> },
                { header: t('doc.quantity'), cell: (h) => <Qty value={h.qty} unit={h.unit} /> },
                { header: t('stock.place'), cell: (h) => <bdi>{h.locationName}</bdi> },
                { header: t('job.number'), cell: (h) => <Link to={`/jobs/${h.jobId}`}><Ltr>#{h.jobNumber}</Ltr></Link> },
                { header: t('audit.by'), cell: (h) => <><bdi>{h.usedBy}</bdi>{h.note && <div className="hint" dir="auto">{h.note}</div>}</> },
                {
                  header: t('common.status'),
                  cell: (h) => (h.status !== 'held' ? <Badge tone={h.status === 'accepted' ? 'ok' : 'rejected'}>{t(`hold.${h.status}`)}</Badge> : (
                    <div className="actions">
                      <Button variant="link" disabled={write.isPending} aria-label={`${t('stock.takeStock')} ${h.sku}`} onClick={() => write.mutate(commands.resolveHold(h.id, { decision: 'accept' }))}>{t('stock.takeStock')}</Button>
                      <Button variant="link" aria-label={`${t('job.reject')} ${h.sku}`} onClick={() => setRejecting(h)}>{t('job.reject')}</Button>
                    </div>
                  )),
                },
              ]} />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {rejecting && (
        <ReasonDialog title={t('stock.rejectUse')} label={t('common.reason')} submit={t('job.reject')} onClose={() => setRejecting(null)}
          onSubmit={(note) => write.mutateAsync(commands.resolveHold(rejecting.id, { decision: 'reject', note }))} />
      )}
    </>
  );
}

export function PlaceList() {
  const { t } = useI18n();
  const { can } = useSession();
  const places = useStockLocations();
  const [editing, setEditing] = useState<StockLocation | 'new' | null>(null);
  return (
    <>
      <PageHeader title={t('nav.stock')} actions={can('inventory.edit') && <Button onClick={() => setEditing('new')}>{t('stock.newPlace')}</Button>} />
      <StockTabs />
      <Card title={t('stock.places')}>
        <Loaded query={places}>
          {(rows) => (
            <DataTable<StockLocation> caption={t('stock.places')} rows={rows} rowKey={(p) => p.id} columns={[
              { header: t('common.name'), cell: (p) => <><bdi>{p.name}</bdi> {p.archivedAt && <Badge>{t('common.archived')}</Badge>}</> },
              { header: t('requests.category'), cell: (p) => t(`place.${p.kind}`) },
              { header: t('stock.person'), cell: (p) => <bdi>{p.userName ?? '—'}</bdi> },
              can('inventory.edit') && { header: t('common.actions'), cell: (p) => <Button variant="link" aria-label={`${t('common.edit')} ${p.name}`} onClick={() => setEditing(p)}>{t('common.edit')}</Button> },
            ]} />
          )}
        </Loaded>
      </Card>
      {editing && <PlaceDialog place={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function PlaceDialog({ place, onClose }: { place: StockLocation | null; onClose: () => void }) {
  const { t } = useI18n();
  const { can } = useSession();
  const people = usePeople();
  const write = useWrite(STALE);
  const [form, setForm] = useState({ kind: place?.kind ?? 'head_office', name: place?.name ?? '', userId: place?.userId ?? '' });
  const set = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });
  return (
    <Dialog title={t(place ? 'stock.editPlace' : 'stock.newPlace')} onClose={onClose}>
      <ActionForm submit={t('common.save')} onCancel={onClose} onSubmit={async () => {
        const holder = form.kind === 'van' && can('user.view') ? { userId: form.userId || null } : {};
        await write.mutateAsync(place
          ? commands.updatePlace(place.id, { version: place.version, name: form.name.trim(), ...holder })
          : commands.createPlace({ kind: form.kind, name: form.name.trim(), ...holder }));
        onClose();
      }}>
        {!place && <Select label={t('requests.category')} value={form.kind} onChange={(e) => set({ kind: e.target.value as 'van' })} options={[['head_office', t('place.head_office')], ['van', t('place.van')]]} />}
        <Field label={t('common.name')} required maxLength={200} value={form.name} onChange={(e) => set({ name: e.target.value })} />
        {form.kind === 'van' && (can('user.view')
          ? <Select label={t('stock.person')} hint={t('stock.personHint')} value={form.userId} placeholder={t('common.none')} onChange={(e) => set({ userId: e.target.value })} options={people.assignable.map((u) => [u.id, u.name])} />
          : <p className="hint">{t('stock.personNeedsAdmin')}</p>)}
        {place && (
          <Button variant={place.archivedAt ? 'secondary' : 'danger'} disabled={write.isPending}
            onClick={() => write.mutate(commands.updatePlace(place.id, { version: place.version, archived: !place.archivedAt }), { onSuccess: onClose })}>
            {t(place.archivedAt ? 'common.restore' : 'common.archive')}
          </Button>
        )}
        <ErrorNote error={write.error} />
      </ActionForm>
    </Dialog>
  );
}

const ORDER_TONES: Record<PurchaseOrderStatus, string> = { ordered: 'pending', partial: 'high', received: 'ok', cancelled: 'neutral' };

export function OrderList() {
  const { t } = useI18n();
  const { formatDay } = useSession();
  const money = useMoney();
  const navigate = useNavigate();
  const list = useListState({ sort: '', order: 'desc' });
  const { limit, cursor } = list.params();
  const orders = useOrders({ q: useDebounced(list.get('q')), status: list.get('status'), limit, cursor });
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader title={t('nav.stock')} actions={<Button onClick={() => setCreating(true)}>{t('order.new')}</Button>} />
      <StockTabs />
      <Card title={t('stock.orders')}>
        <FilterBar>
          <Field label={t('order.search')} type="search" value={list.get('q')} onChange={(e) => list.set({ q: e.target.value })} />
          <Select label={t('common.status')} value={list.get('status')} placeholder={t('common.all')} onChange={(e) => list.set({ status: e.target.value })} options={PURCHASE_ORDER_STATUSES.map((s) => [s, t(`orderStatus.${s}`)])} />
        </FilterBar>
        <Loaded query={orders}>
          {(page) => (
            <>
              <DataTable<PurchaseOrder> caption={t('stock.orders')} rows={page.items} rowKey={(o) => o.id} columns={[
                { header: t('order.number'), cell: (o) => <Link to={`/stock/orders/${o.id}`}><Ltr>#{o.number}</Ltr></Link> },
                { header: t('order.supplier'), cell: (o) => <bdi>{o.supplier}</bdi> },
                { header: t('order.expected'), cell: (o) => (o.expectedOn ? formatDay(o.expectedOn) : '—') },
                { header: t('order.cost'), cell: (o) => <Ltr>{money(o.total, o.currency)}</Ltr> },
                { header: t('common.status'), cell: (o) => <Badge tone={ORDER_TONES[o.status]}>{t(`orderStatus.${o.status}`)}</Badge> },
              ]} />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {creating && <OrderDialog onClose={() => setCreating(false)} onSaved={(id) => void navigate(`/stock/orders/${id}`)} />}
    </>
  );
}

function OrderDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string) => void }) {
  const { t } = useI18n();
  const write = useWrite<OrderDetail>(['orders']);
  const [form, setForm] = useState({ supplier: '', expectedOn: '', notes: '' });
  const [lines, setLines] = useState([{ key: 1, itemId: '', qty: '', unitCost: '' }]);
  const set = (key: number, changes: object) => setLines(lines.map((l) => (l.key === key ? { ...l, ...changes } : l)));
  return (
    <Dialog title={t('order.new')} onClose={onClose}>
      <ActionForm submit={t('order.place')} onCancel={onClose} onSubmit={async () => {
        const saved = await write.mutateAsync(commands.createOrder({
          supplier: form.supplier.trim(), ...(form.expectedOn ? { expectedOn: form.expectedOn } : {}), ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
          lines: lines.map(({ itemId, qty, unitCost }) => ({ itemId, qty, unitCost })),
        }));
        onSaved(saved.id);
      }}>
        <div className="pair">
          <Field label={t('order.supplier')} required maxLength={200} value={form.supplier} onChange={(e) => setForm({ ...form, supplier: e.target.value })} />
          <Field label={t('order.expected')} type="date" value={form.expectedOn} onChange={(e) => setForm({ ...form, expectedOn: e.target.value })} />
        </div>
        {lines.map((line, i) => (
          <fieldset key={line.key}>
            <legend>{t('doc.line', { n: i + 1 })}</legend>
            <ItemPicker value={line.itemId} onChange={(itemId) => set(line.key, { itemId })} />
            <div className="pair">
              <Field label={t('doc.quantity')} dir="ltr" inputMode="decimal" pattern={QUANTITY} required value={line.qty} onChange={(e) => set(line.key, { qty: e.target.value })} />
              <Field label={t('order.unitCost')} dir="ltr" inputMode="decimal" pattern={MONEY} required value={line.unitCost} onChange={(e) => set(line.key, { unitCost: e.target.value })} />
            </div>
            {lines.length > 1 && <Button variant="link" onClick={() => setLines(lines.filter((l) => l.key !== line.key))}>{t('doc.removeLine', { n: i + 1 })}</Button>}
          </fieldset>
        ))}
        <Button variant="secondary" onClick={() => setLines([...lines, { key: Math.max(...lines.map((l) => l.key)) + 1, itemId: '', qty: '', unitCost: '' }])}>{t('doc.addLine')}</Button>
        <TextArea label={t('common.notes')} maxLength={2000} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
        <p className="hint">{t('order.costHint')}</p>
      </ActionForm>
    </Dialog>
  );
}

export function OrderView() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const order = useOrder(id);
  return (
    <Loaded query={order}>
      {(data) => (
        <>
          <PageHeader title={t('order.numbered', { n: data.number })} back={['/stock/orders', t('stock.orders')]} />
          <OrderBody order={data} />
        </>
      )}
    </Loaded>
  );
}

function OrderBody({ order }: { order: OrderDetail }) {
  const { t } = useI18n();
  const { formatDay, formatDateTime } = useSession();
  const money = useMoney();
  const write = useWrite(['orders', ...STALE]);
  const [receiving, setReceiving] = useState(false);
  const open = order.status === 'ordered' || order.status === 'partial';
  return (
    <div className="columns">
      <div>
        <Card title={t('doc.lines')}>
          <DataTable caption={t('doc.lines')} rows={order.lines} rowKey={(l) => l.id} columns={[
            { header: t('stock.item'), cell: (l) => <><Ltr>{l.sku}</Ltr> <bdi>{l.itemName}</bdi></> },
            { header: t('order.ordered'), cell: (l) => <Qty value={l.qty} unit={l.unit} /> },
            { header: t('order.received'), cell: (l) => <Qty value={l.receivedQty} unit={l.unit} /> },
            { header: t('order.unitCost'), cell: (l) => <Ltr>{money(l.unitCost, order.currency, true)}</Ltr> },
          ]} />
        </Card>
        <Card title={t('order.receipts')} actions={open && <Button onClick={() => setReceiving(true)}>{t('order.receive')}</Button>}>
          {!order.receipts.length && <p className="state">{t('state.empty')}</p>}
          <ul className="plain">
            {order.receipts.map((r) => (
              <li key={r.id}>
                <div className="row"><strong>{t('order.receiptNumbered', { n: r.number })}</strong><span>{formatDateTime(r.receivedAt)}</span><bdi>{r.locationName}</bdi></div>
                <div className="hint"><bdi>{r.receivedBy}</bdi>{r.supplierReference && <> · <Ltr>{r.supplierReference}</Ltr></>}</div>
                {r.lines.map((l) => <div key={l.lineId}><Qty value={l.qty} /> × <bdi>{l.itemName}</bdi></div>)}
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <Card title={t('customer.details')}>
        <p><Badge tone={ORDER_TONES[order.status]}>{t(`orderStatus.${order.status}`)}</Badge></p>
        <dl className="facts">
          <dt>{t('order.supplier')}</dt><dd><bdi>{order.supplier}</bdi></dd>
          <dt>{t('order.expected')}</dt><dd>{order.expectedOn ? formatDay(order.expectedOn) : '—'}</dd>
          <dt>{t('order.cost')}</dt><dd><Ltr>{money(order.total, order.currency)}</Ltr></dd>
          <dt>{t('common.notes')}</dt><dd dir="auto">{order.notes ?? '—'}</dd>
        </dl>
        {order.status === 'ordered' && <Button variant="danger" disabled={write.isPending} onClick={() => write.mutate(commands.cancelOrder(order.id, order.version))}>{t('order.cancel')}</Button>}
        <ErrorNote error={write.error} />
      </Card>
      {receiving && <ReceiveDialog order={order} onClose={() => setReceiving(false)} />}
    </div>
  );
}

function ReceiveDialog({ order, onClose }: { order: OrderDetail; onClose: () => void }) {
  const { t } = useI18n();
  const places = usePlaceOptions();
  const write = useWrite(['orders', ...STALE]);
  const rest = (l: OrderDetail['lines'][number]) => plain((Number(l.qty) - Number(l.receivedQty)).toFixed(3));
  const waiting = order.lines.filter((l) => Number(rest(l)) > 0);
  const [form, setForm] = useState({ locationId: '', supplierReference: '' });
  const [counts, setCounts] = useState<Record<string, string>>(() => Object.fromEntries(waiting.map((l) => [l.id, rest(l)])));
  return (
    <Dialog title={t('order.receive')} onClose={onClose}>
      <ActionForm submit={t('order.book')} onCancel={onClose} onSubmit={async () => {
        await write.mutateAsync(commands.receiveGoods(order.id, {
          locationId: form.locationId, ...(form.supplierReference.trim() ? { supplierReference: form.supplierReference.trim() } : {}),
          lines: Object.entries(counts).filter(([, qty]) => Number(qty) > 0).map(([lineId, qty]) => ({ lineId, qty })),
        }));
        onClose();
      }}>
        <p>{t('order.receiveHint')}</p>
        <div className="pair">
          <Select label={t('order.into')} required value={form.locationId} placeholder={t('stock.choosePlace')} options={places} onChange={(e) => setForm({ ...form, locationId: e.target.value })} />
          <Field label={t('order.deliveryNote')} maxLength={200} value={form.supplierReference} onChange={(e) => setForm({ ...form, supplierReference: e.target.value })} />
        </div>
        {waiting.map((l) => (
          <Field key={l.id} label={<><Ltr>{l.sku}</Ltr> <bdi>{l.itemName}</bdi></>} hint={t('order.waiting', { n: rest(l) })} dir="ltr" inputMode="decimal" pattern={QUANTITY}
            value={counts[l.id] ?? ''} onChange={(e) => setCounts({ ...counts, [l.id]: e.target.value })} />
        ))}
      </ActionForm>
    </Dialog>
  );
}

/** Parts used on and held for one job. */
export function JobStockCard({ jobId, open }: { jobId: string; open: boolean }) {
  const { t } = useI18n();
  const { can } = useSession();
  const movements = useStockMovements({ jobId, limit: 50 });
  const reservations = useReservations({ jobId, active: true, limit: 50 }, can('inventory.reserve'));
  const [dialog, setDialog] = useState<'use' | 'reserve' | null>(null);
  return (
    <Card title={t('stock.onJob')} actions={open && (
      <>
        {can('inventory.use') && <Button variant="secondary" onClick={() => setDialog('use')}>{t('stock.kind.use')}</Button>}
        {can('inventory.reserve') && <Button variant="secondary" onClick={() => setDialog('reserve')}>{t('stock.reserve')}</Button>}
      </>
    )}>
      <Loaded query={movements}>{(page) => <MovementTable rows={page.items} />}</Loaded>
      {Boolean(reservations.data?.items.length) && (
        <>
          <h3>{t('stock.reservations')}</h3>
          <ul className="plain">
            {reservations.data!.items.map((r) => <li key={r.id} className="row"><span><Ltr>{r.sku}</Ltr> <bdi>{r.itemName}</bdi></span><Qty value={r.qty} unit={r.unit} /><bdi>{r.locationName}</bdi></li>)}
          </ul>
        </>
      )}
      {dialog === 'use' && <MoveDialog jobId={jobId} onClose={() => setDialog(null)} />}
      {dialog === 'reserve' && <ReserveDialog jobId={jobId} onClose={() => setDialog(null)} />}
    </Card>
  );
}
