/** Pieces that quotations, invoices, stock and contracts share. */
import type { DocumentLine, DocumentTotals, Item, Job, TaxAmount } from '@core-field/shared-types';
import { MAX_DOCUMENT_LINES } from '@core-field/validation';
import { useState } from 'react';
import { commands, useActiveTaxRates, useItems, useJobs, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { ActionForm, Button, DataTable, Dialog, Field, Ltr, Select, TextArea } from '../ui/index.js';
import { useDebounced } from '../ui/list-state.js';
import { CustomerPicker } from './shared.js';

export const MONEY = '\\d{1,11}(\\.\\d{1,3})?';
export const QUANTITY = '\\d{1,9}(\\.\\d{1,3})?';

/** "2.000" is stored; "2" is read. */
export const plain = (value: string) => (value.includes('.') ? value.replace(/\.?0+$/, '') : value);

/** A document keeps its own currency, whatever the company uses today. */
export function useMoney() {
  const { me, locale } = useSession();
  return (amount: string, currency = me.tenant.currency, exact = false) => {
    const own = currency === me.tenant.currency ? { minimumFractionDigits: me.tenant.currencyDecimals, maximumFractionDigits: me.tenant.currencyDecimals } : {};
    // A unit price may be finer than the currency's smallest coin.
    const digits = exact ? { ...own, maximumFractionDigits: 3 } : own;
    return new Intl.NumberFormat(locale, { style: 'currency', currency, ...digits }).format(Number(amount));
  };
}

export interface LineForm {
  key: string;
  description: string;
  itemId: string | null;
  quantity: string;
  unitPrice: string;
  discountAmount: string;
  /** Empty until chosen, "none" for no tax: leaving tax out has to be a decision. */
  tax: string;
}

const NO_TAX = 'none';
const emptyLine = (): LineForm => ({ key: crypto.randomUUID(), description: '', itemId: null, quantity: '1', unitPrice: '', discountAmount: '', tax: '' });

export const linesOf = (lines: DocumentLine[]): LineForm[] => lines.map((l) => ({
  key: crypto.randomUUID(), description: l.description, itemId: l.itemId, quantity: plain(l.quantity), unitPrice: plain(l.unitPrice),
  discountAmount: Number(l.discountAmount) ? plain(l.discountAmount) : '', tax: l.taxRateId ?? NO_TAX,
}));

const lineBody = (l: LineForm) => ({
  description: l.description.trim(), itemId: l.itemId, quantity: l.quantity, unitPrice: l.unitPrice,
  ...(l.discountAmount ? { discountAmount: l.discountAmount } : {}), taxRateId: l.tax === NO_TAX ? null : l.tax,
});

function LinesEditor({ lines, onChange }: { lines: LineForm[]; onChange: (lines: LineForm[]) => void }) {
  const { t } = useI18n();
  const { can } = useSession();
  const rates = useActiveTaxRates();
  const [term, setTerm] = useState('');
  const search = useDebounced(term);
  const items = useItems({ q: search, limit: 20 }, can('inventory.view') && search.trim() !== '');
  const standard = rates.data?.find((r) => r.isDefault)?.id ?? '';
  const set = (key: string, changes: Partial<LineForm>) => onChange(lines.map((l) => (l.key === key ? { ...l, ...changes } : l)));
  const addItem = (item: Item) => {
    const line = { ...emptyLine(), description: item.name, itemId: item.id, unitPrice: item.salePrice ? plain(item.salePrice) : '', tax: item.taxRateId ?? standard };
    // The first, still empty line is used before another is added.
    onChange([...lines.filter((l) => l.description || l.unitPrice), line]);
    setTerm('');
  };
  return (
    <>
      {lines.map((line, i) => (
        <fieldset key={line.key}>
          <legend>{t('doc.line', { n: i + 1 })}</legend>
          <Field label={t('common.description')} required maxLength={1000} value={line.description} onChange={(e) => set(line.key, { description: e.target.value })} />
          <div className="pair">
            <Field label={t('doc.quantity')} dir="ltr" inputMode="decimal" pattern={QUANTITY} required value={line.quantity} onChange={(e) => set(line.key, { quantity: e.target.value })} />
            <Field label={t('doc.unitPrice')} dir="ltr" inputMode="decimal" pattern={MONEY} required value={line.unitPrice} onChange={(e) => set(line.key, { unitPrice: e.target.value })} />
            <Field label={t('doc.discount')} dir="ltr" inputMode="decimal" pattern={MONEY} value={line.discountAmount} onChange={(e) => set(line.key, { discountAmount: e.target.value })} />
            <Select label={t('doc.tax')} required value={line.tax} placeholder={t('doc.chooseTax')} onChange={(e) => set(line.key, { tax: e.target.value })}
              options={[
                [NO_TAX, t('doc.noTax')] as const,
                ...(rates.data ?? []).map((r) => [r.id, `${r.name} (${plain(r.ratePercent)}%)`] as const),
                // Kept in sight, so that the person sees why the server refuses it.
                ...(line.tax && line.tax !== NO_TAX && rates.data && !rates.data.some((r) => r.id === line.tax) ? [[line.tax, t('doc.oldTax')] as const] : []),
              ]} />
          </div>
          {lines.length > 1 && <Button variant="link" onClick={() => onChange(lines.filter((l) => l.key !== line.key))}>{t('doc.removeLine', { n: i + 1 })}</Button>}
        </fieldset>
      ))}
      {lines.length < MAX_DOCUMENT_LINES && (
        <div className="form-actions">
          <Button variant="secondary" onClick={() => onChange([...lines, { ...emptyLine(), tax: standard }])}>{t('doc.addLine')}</Button>
        </div>
      )}
      {can('inventory.view') && (
        <>
          <Field label={t('doc.fromStock')} type="search" value={term} onChange={(e) => setTerm(e.target.value)} />
          {search.trim() && (
            <ul className="plain">
              {(items.data?.items ?? []).map((item) => (
                <li key={item.id}><Button variant="link" onClick={() => addItem(item)}><Ltr>{item.sku}</Ltr> <bdi>{item.name}</bdi></Button></li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}

export interface DocumentDraft {
  id: string;
  version: number;
  day: string | null;
  notes: string | null;
  lines: DocumentLine[];
}

/** Writes a quotation or an invoice. The server works out every total. */
export function DocumentDialog({ kind, customer, jobId, draft, onClose, onSaved }: {
  kind: 'quotation' | 'invoice';
  customer?: [id: string, name: string];
  jobId?: string;
  draft?: DocumentDraft;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  const { t } = useI18n();
  const write = useWrite<{ id: string }>([`${kind}s`]);
  const [customerId, setCustomerId] = useState(customer?.[0] ?? '');
  const [day, setDay] = useState(draft?.day ?? '');
  const [notes, setNotes] = useState(draft?.notes ?? '');
  const [lines, setLines] = useState<LineForm[]>(() => (draft ? linesOf(draft.lines) : [emptyLine()]));
  async function save() {
    const body = { [kind === 'quotation' ? 'validUntil' : 'dueOn']: day || null, notes: notes.trim() || null, lines: lines.map(lineBody) };
    const saved = await write.mutateAsync(draft
      ? commands.updateDocument(kind, draft.id, { ...body, version: draft.version })
      : commands.createDocument(kind, { ...body, customerId, ...(jobId ? { jobId } : {}) }));
    onClose();
    onSaved?.(saved.id);
  }
  return (
    <Dialog title={t(draft ? `${kind}.edit` : `${kind}.new`)} onClose={onClose}>
      <ActionForm submit={t('doc.saveDraft')} onCancel={onClose} onSubmit={save}>
        {customer ? <p><strong><bdi>{customer[1]}</bdi></strong></p> : <CustomerPicker value={customerId} onChange={setCustomerId} />}
        <Field label={t(kind === 'quotation' ? 'quotation.validUntil' : 'invoice.dueOn')} type="date" value={day} onChange={(e) => setDay(e.target.value)} />
        <LinesEditor lines={lines} onChange={setLines} />
        <TextArea label={t('common.notes')} hint={t('doc.notesHint')} maxLength={4000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        <p className="hint">{t('doc.totalsHint')}</p>
      </ActionForm>
    </Dialog>
  );
}

export function DocumentLines({ lines, totals, taxes }: {
  lines: Array<DocumentLine & { creditedQuantity?: string }>;
  totals: DocumentTotals;
  taxes: TaxAmount[];
}) {
  const { t } = useI18n();
  const money = useMoney();
  const show = (amount: string, exact = false) => <Ltr>{money(amount, totals.currency, exact)}</Ltr>;
  const credited = lines.some((l) => Number(l.creditedQuantity ?? 0));
  return (
    <>
      <DataTable
        caption={t('doc.lines')}
        rows={lines}
        rowKey={(l) => String(l.lineNumber)}
        columns={[
          { header: t('common.description'), cell: (l) => <span dir="auto">{l.description}</span> },
          { header: t('doc.quantity'), cell: (l) => <Ltr>{plain(l.quantity)}</Ltr> },
          { header: t('doc.unitPrice'), cell: (l) => show(l.unitPrice, true) },
          lines.some((l) => Number(l.discountAmount)) && { header: t('doc.discount'), cell: (l) => show(l.discountAmount) },
          { header: t('doc.net'), cell: (l) => show(l.net) },
          { header: t('doc.tax'), cell: (l) => <>{show(l.tax)} <span className="hint"><bdi>{l.taxName ? `${l.taxName} ${plain(l.taxRatePercent)}%` : t('doc.noTax')}</bdi></span></> },
          { header: t('doc.gross'), cell: (l) => show(l.gross) },
          credited && { header: t('invoice.creditedQuantity'), cell: (l) => <Ltr>{plain(l.creditedQuantity ?? '0')}</Ltr> },
        ]}
      />
      <dl className="facts totals">
        <dt>{t('doc.subtotal')}</dt><dd>{show(totals.subtotal)}</dd>
        {taxes.map((x) => (
          <div key={`${x.name} ${x.ratePercent}`} className="fact"><dt><bdi>{x.name}</bdi> <Ltr>{plain(x.ratePercent)}%</Ltr></dt><dd>{show(x.amount)}</dd></div>
        ))}
        {taxes.length !== 1 && <><dt>{t('doc.taxTotal')}</dt><dd>{show(totals.tax)}</dd></>}
        {Number(totals.roundingAdjustment) !== 0 && <><dt>{t('doc.rounding')}</dt><dd>{show(totals.roundingAdjustment)}</dd></>}
        <dt><strong>{t('doc.total')}</strong></dt><dd><strong>{show(totals.total)}</strong></dd>
      </dl>
      {totals.priceIncludesTax && <p className="hint">{t('settings.includesTax')}</p>}
    </>
  );
}

/** The tax by name and rate over the lines, added in whole thousandths so nothing is lost. */
export function taxesOf(lines: DocumentLine[]): TaxAmount[] {
  const sums = new Map<string, { name: string; ratePercent: string; units: bigint }>();
  for (const tax of lines.flatMap((l) => l.taxes)) {
    const key = `${tax.name} ${tax.ratePercent}`;
    const sum = sums.get(key) ?? { name: tax.name, ratePercent: tax.ratePercent, units: 0n };
    sum.units += BigInt(tax.amount.replace('.', ''));
    sums.set(key, sum);
  }
  return [...sums.values()].map(({ units, ...rest }) => {
    const text = units.toString().padStart(4, '0');
    return { ...rest, amount: `${text.slice(0, -3)}.${text.slice(-3)}` };
  });
}

export function JobPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { t } = useI18n();
  const [term, setTerm] = useState('');
  const [chosen, setChosen] = useState<[string, string] | null>(null);
  const jobs = useJobs({ q: useDebounced(term), open: true, limit: 20 });
  const name = (j: Job) => `#${j.number} ${j.customerName ?? ''}`;
  const options = (jobs.data?.items ?? []).map((j) => [j.id, name(j)] as [string, string]);
  if (chosen && chosen[0] === value && !options.some(([id]) => id === value)) options.unshift(chosen);
  return (
    <div className="pair">
      <Field label={t('job.search')} type="search" value={term} onChange={(e) => setTerm(e.target.value)} />
      <Select label={t('job.number')} required value={value} placeholder={t('stock.chooseJob')} options={options}
        onChange={(e) => { setChosen(options.find(([id]) => id === e.target.value) ?? null); onChange(e.target.value); }} />
    </div>
  );
}

export function ItemPicker({ value, onChange, label }: { value: string; onChange: (id: string, item: Item | undefined) => void; label?: string }) {
  const { t } = useI18n();
  const [term, setTerm] = useState('');
  const [chosen, setChosen] = useState<Item | null>(null);
  const items = useItems({ q: useDebounced(term), limit: 20 });
  const found = [...(items.data?.items ?? [])];
  if (chosen && chosen.id === value && !found.some((i) => i.id === value)) found.unshift(chosen);
  return (
    <div className="pair">
      <Field label={t('stock.findItem')} type="search" value={term} onChange={(e) => setTerm(e.target.value)} />
      <Select label={label ?? t('stock.item')} required value={value} placeholder={t('stock.chooseItem')} options={found.map((i) => [i.id, `${i.sku} ${i.name}`])}
        onChange={(e) => {
          const item = found.find((i) => i.id === e.target.value);
          setChosen(item ?? null);
          onChange(e.target.value, item);
        }} />
    </div>
  );
}

/** Asks for a reason before something that cannot be taken back. */
export function ReasonDialog({ title, label, hint, required = true, submit, onSubmit, onClose }: {
  title: string;
  label: string;
  hint?: string;
  required?: boolean;
  submit: string;
  onSubmit: (reason: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <Dialog title={title} onClose={onClose}>
      <ActionForm submit={submit} onCancel={onClose} onSubmit={async () => { await onSubmit(reason.trim()); onClose(); }}>
        {hint && <p>{hint}</p>}
        <TextArea label={label} required={required} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
      </ActionForm>
    </Dialog>
  );
}
