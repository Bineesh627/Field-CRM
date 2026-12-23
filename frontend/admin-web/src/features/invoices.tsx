import type { Invoice, InvoiceDetail as Detail, Payment } from '@core-field/shared-types';
import { INVOICE_STATES, type InvoiceState, PAYMENT_METHODS, type PaymentMethod } from '@core-field/validation';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { commands, useInvoice, useInvoices, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import {
  ActionForm, Badge, Button, Card, DataTable, Dialog, ErrorNote, Field, FilterBar, Loaded, Ltr, PageHeader, Pager, Select, TextArea,
} from '../ui/index.js';
import { useDebounced, useListState } from '../ui/list-state.js';
import { DocumentDialog, DocumentLines, MONEY, plain, QUANTITY, ReasonDialog, useMoney } from './commercial.js';
import { TaxLockNotice } from './tax-approval.js';

const TONES: Record<InvoiceState, string> = {
  draft: 'neutral', unpaid: 'pending', part_paid: 'high', overdue: 'danger', paid: 'ok', credited: 'neutral', void: 'neutral', discarded: 'neutral',
};

export function InvoiceBadge({ state }: { state: InvoiceState }) {
  const { t } = useI18n();
  return <Badge tone={TONES[state]}>{t(`invoiceState.${state}`)}</Badge>;
}

export function InvoiceList() {
  const { t } = useI18n();
  const { can, formatDay } = useSession();
  const money = useMoney();
  const navigate = useNavigate();
  const list = useListState({ sort: '', order: 'desc' });
  const { limit, cursor } = list.params();
  const invoices = useInvoices({ q: useDebounced(list.get('q')), state: list.get('state'), limit, cursor });
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader title={t('nav.invoices')} actions={can('invoice.edit') && <Button onClick={() => setCreating(true)}>{t('invoice.new')}</Button>} />
      <Card>
        <FilterBar>
          <Field label={t('doc.search')} type="search" value={list.get('q')} onChange={(e) => list.set({ q: e.target.value })} />
          <Select label={t('common.status')} value={list.get('state')} placeholder={t('common.all')} onChange={(e) => list.set({ state: e.target.value })}
            options={INVOICE_STATES.map((s) => [s, t(`invoiceState.${s}`)])} />
        </FilterBar>
        <Loaded query={invoices}>
          {(page) => (
            <>
              <DataTable<Invoice>
                caption={t('nav.invoices')}
                rows={page.items}
                rowKey={(i) => i.id}
                empty={list.get('q') || list.get('state') ? t('state.noMatches') : undefined}
                columns={[
                  { header: t('invoice.number'), cell: (i) => <Link to={`/invoices/${i.id}`}>{i.number ? <Ltr>#{i.number}</Ltr> : t('invoice.draft')}</Link> },
                  { header: t('customer.pick'), cell: (i) => <bdi>{i.customerName}</bdi> },
                  { header: t('doc.total'), cell: (i) => <Ltr>{money(i.total, i.currency)}</Ltr> },
                  { header: t('invoice.balance'), cell: (i) => <Ltr>{money(i.balance, i.currency)}</Ltr> },
                  { header: t('invoice.dueOn'), cell: (i) => (i.dueOn ? formatDay(i.dueOn) : '—') },
                  { header: t('common.status'), cell: (i) => <InvoiceBadge state={i.state} /> },
                ]}
              />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {creating && <DocumentDialog kind="invoice" onClose={() => setCreating(false)} onSaved={(id) => void navigate(`/invoices/${id}`)} />}
    </>
  );
}

export function InvoiceDetail() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const invoice = useInvoice(id);
  return (
    <Loaded query={invoice}>
      {(data) => (
        <>
          <PageHeader title={data.number ? t('invoice.numbered', { n: data.number }) : t('invoice.draft')} back={['/invoices', t('nav.invoices')]} />
          <InvoiceView invoice={data} />
        </>
      )}
    </Loaded>
  );
}

type Open = { kind: 'edit' | 'discard' | 'issue' | 'void' | 'pay' | 'credit' } | { kind: 'refund'; payment: Payment };

function InvoiceView({ invoice }: { invoice: Detail }) {
  const { t } = useI18n();
  const { can, formatDay, formatDateTime } = useSession();
  const money = useMoney();
  const write = useWrite<Detail>(['invoices', 'quotations']);
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  const show = (amount: string) => <Ltr>{money(amount, invoice.currency)}</Ltr>;
  const draft = invoice.state === 'draft';
  const issued = !draft && invoice.state !== 'void' && invoice.state !== 'discarded';
  const owed = Number(invoice.balance) > 0;
  const untouched = !invoice.payments.length && !invoice.creditNotes.length;
  const party = (key: 'seller' | 'buyer') => invoice[key] && (
    <div>
      <h3>{t(`invoice.${key}`)}</h3>
      <strong><bdi>{invoice[key].name}</bdi></strong>
      {invoice[key].details && <p className="lines" dir="auto">{invoice[key].details}</p>}
    </div>
  );
  return (
    <div className="columns">
      <div>
        <Card title={t('doc.lines')}>
          <div className="pair">{party('seller')}{party('buyer')}</div>
          <DocumentLines lines={invoice.lines} totals={invoice} taxes={invoice.taxes} />
          {invoice.notes && <p dir="auto">{invoice.notes}</p>}
        </Card>
        {issued && (
          <Card title={t('invoice.payments')} actions={owed && can('payment.record') && <Button onClick={() => setOpen({ kind: 'pay' })}>{t('invoice.pay')}</Button>}>
            <DataTable<Payment> caption={t('invoice.payments')} rows={invoice.payments} rowKey={(p) => p.id} columns={[
              { header: t('common.date'), cell: (p) => formatDateTime(p.paidAt) },
              { header: t('job.amount'), cell: (p) => show(p.amount) },
              { header: t('invoice.method'), cell: (p) => <>{t(`method.${p.method}`)} {p.reference && <Ltr>{p.reference}</Ltr>}</> },
              { header: t('audit.by'), cell: (p) => <bdi>{p.receivedBy ?? p.provider ?? '—'}</bdi> },
              { header: t('invoice.refunded'), cell: (p) => show(p.refunded) },
              can('payment.refund') && {
                header: t('common.actions'),
                cell: (p) => Number(p.refunded) < Number(p.amount) && <Button variant="link" onClick={() => setOpen({ kind: 'refund', payment: p })}>{t('invoice.refund')}</Button>,
              },
            ]} />
            {invoice.refunds.length > 0 && (
              <>
                <h3>{t('invoice.refunds')}</h3>
                <ul className="plain">
                  {invoice.refunds.map((r) => (
                    <li key={r.id}><div className="row"><span>{formatDateTime(r.refundedAt)} · {t(`method.${r.method}`)}</span>{show(r.amount)}</div><div className="hint"><bdi>{r.refundedBy}</bdi> · <bdi>{r.reason}</bdi></div></li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        )}
        {issued && (
          <Card title={t('invoice.creditNotes')} actions={can('payment.refund') && invoice.state !== 'credited' && <Button variant="secondary" onClick={() => setOpen({ kind: 'credit' })}>{t('invoice.credit')}</Button>}>
            {!invoice.creditNotes.length && <p className="state">{t('state.empty')}</p>}
            <ul className="plain">
              {invoice.creditNotes.map((c) => (
                <li key={c.id}>
                  <div className="row"><strong>{t('invoice.creditNumbered', { n: c.number })}</strong><span>{formatDateTime(c.issuedAt)}</span>{show(c.total)}</div>
                  <div className="hint"><bdi>{c.issuedBy}</bdi> · <bdi>{c.reason}</bdi></div>
                  {c.lines.map((l) => <div key={l.lineId} className="row"><span><Ltr>{plain(l.quantity)}</Ltr> × <bdi>{l.description}</bdi></span>{show(l.gross)}</div>)}
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
      <div>
        <Card title={t('customer.details')}>
          <p><InvoiceBadge state={invoice.state} /></p>
          <dl className="facts">
            <dt>{t('customer.pick')}</dt>
            <dd>{can('customer.view') ? <Link to={`/customers/${invoice.customerId}`}><bdi>{invoice.customerName}</bdi></Link> : <bdi>{invoice.customerName}</bdi>}</dd>
            {invoice.jobId && can('job.view') && <><dt>{t('job.number')}</dt><dd><Link to={`/jobs/${invoice.jobId}`}>{t('common.open')}</Link></dd></>}
            {invoice.quotationId && can('quotation.view') && <><dt>{t('quotation.number')}</dt><dd><Link to={`/quotations/${invoice.quotationId}`}>{t('common.open')}</Link></dd></>}
            {invoice.issuedAt && <><dt>{t('invoice.issued')}</dt><dd>{formatDateTime(invoice.issuedAt)}</dd></>}
            <dt>{t('invoice.dueOn')}</dt><dd>{invoice.dueOn ? formatDay(invoice.dueOn) : '—'}</dd>
            {issued && (
              <>
                <dt>{t('doc.total')}</dt><dd>{show(invoice.total)}</dd>
                <dt>{t('invoice.credited')}</dt><dd>{show(invoice.credited)}</dd>
                <dt>{t('invoice.paid')}</dt><dd>{show(invoice.paid)}</dd>
                <dt>{t('invoice.refunded')}</dt><dd>{show(invoice.refunded)}</dd>
                <dt><strong>{t('invoice.balance')}</strong></dt><dd><strong>{show(invoice.balance)}</strong></dd>
              </>
            )}
            {invoice.voidReason && <><dt>{t('invoice.voidReason')}</dt><dd dir="auto">{invoice.voidReason}</dd></>}
          </dl>
          {draft && invoice.lines.some((l) => l.taxRateId !== null) && <TaxLockNotice />}
          {Number(invoice.balance) < 0 && <p className="hint">{t('invoice.owesCustomer')}</p>}
          <div className="form-actions">
            {draft && can('invoice.edit') && <Button variant="secondary" onClick={() => setOpen({ kind: 'edit' })}>{t('common.edit')}</Button>}
            {draft && can('invoice.issue') && <Button onClick={() => setOpen({ kind: 'issue' })}>{t('invoice.issue')}</Button>}
            {draft && can('invoice.edit') && <Button variant="danger" onClick={() => setOpen({ kind: 'discard' })}>{t('invoice.discard')}</Button>}
            {issued && untouched && can('invoice.void') && <Button variant="danger" onClick={() => setOpen({ kind: 'void' })}>{t('invoice.void')}</Button>}
          </div>
        </Card>
        {issued && (
          <Card title={t('invoice.reminders')} actions={owed && can('payment.record') && (
            <Button variant="secondary" disabled={write.isPending} onClick={() => write.mutate(commands.remindInvoice(invoice.id))}>{t('invoice.remind')}</Button>
          )}>
            <ErrorNote error={write.error} />
            {!invoice.reminders.length && <p className="state">{t('state.empty')}</p>}
            <ul className="plain">
              {invoice.reminders.map((r) => (
                <li key={r.at}>{formatDateTime(r.at)} · <Ltr>{r.sentTo}</Ltr> <span className="hint">{t(r.offsetDays === null ? 'invoice.byHand' : 'invoice.automatic')}</span></li>
              ))}
            </ul>
          </Card>
        )}
      </div>
      {open?.kind === 'edit' && (
        <DocumentDialog kind="invoice" customer={[invoice.customerId, invoice.customerName]} onClose={close}
          draft={{ id: invoice.id, version: invoice.version, day: invoice.dueOn, notes: invoice.notes, lines: invoice.lines }} />
      )}
      {(open?.kind === 'issue' || open?.kind === 'discard') && (
        <Dialog title={t(`invoice.${open.kind}`)} onClose={close}>
          <ActionForm submit={t(`invoice.${open.kind}`)} onCancel={close}
            onSubmit={async () => { await write.mutateAsync(commands.invoiceStep(invoice.id, open.kind as 'issue', { version: invoice.version })); close(); }}>
            <p>{t(`invoice.${open.kind}Hint`)}</p>
          </ActionForm>
        </Dialog>
      )}
      {open?.kind === 'void' && (
        <ReasonDialog title={t('invoice.void')} hint={t('invoice.voidHint')} label={t('common.reason')} submit={t('invoice.void')} onClose={close}
          onSubmit={(reason) => write.mutateAsync(commands.invoiceStep(invoice.id, 'void', { version: invoice.version, reason }))} />
      )}
      {open?.kind === 'pay' && <PaymentDialog invoice={invoice} onClose={close} />}
      {open?.kind === 'refund' && <PaymentDialog invoice={invoice} payment={open.payment} onClose={close} />}
      {open?.kind === 'credit' && <CreditDialog invoice={invoice} onClose={close} />}
    </div>
  );
}

/** Records money received, or with `payment` money given back from it. */
function PaymentDialog({ invoice, payment, onClose }: { invoice: Detail; payment?: Payment; onClose: () => void }) {
  const { t } = useI18n();
  const money = useMoney();
  const write = useWrite<Detail>(['invoices']);
  const [form, setForm] = useState({ amount: payment ? '' : plain(invoice.balance), method: (payment?.method ?? 'bank_transfer'), reference: '', reason: '' });
  const set = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });
  return (
    <Dialog title={t(payment ? 'invoice.refund' : 'invoice.pay')} onClose={onClose}>
      <ActionForm submit={t(payment ? 'invoice.recordRefund' : 'invoice.recordPayment')} onCancel={onClose} onSubmit={async () => {
        const body = { amount: form.amount, method: form.method, ...(form.reference.trim() ? { reference: form.reference.trim() } : {}) };
        await write.mutateAsync(payment
          ? commands.refundPayment(invoice.id, { ...body, paymentId: payment.id, reason: form.reason.trim() })
          : commands.recordPayment(invoice.id, body));
        onClose();
      }}>
        <p>{payment
          ? t('invoice.refundHint', { amount: money(payment.amount, invoice.currency), refunded: money(payment.refunded, invoice.currency) })
          : t('invoice.payHint', { amount: money(invoice.balance, invoice.currency) })}</p>
        <div className="pair">
          <Field label={`${t('job.amount')} (${invoice.currency})`} dir="ltr" inputMode="decimal" pattern={MONEY} required value={form.amount} onChange={(e) => set({ amount: e.target.value })} />
          <Select label={t('invoice.method')} value={form.method} onChange={(e) => set({ method: e.target.value as PaymentMethod })}
            options={PAYMENT_METHODS.map((m) => [m, t(`method.${m}`)])} />
        </div>
        <Field label={t('invoice.reference')} maxLength={200} value={form.reference} onChange={(e) => set({ reference: e.target.value })} />
        {payment && <TextArea label={t('common.reason')} required maxLength={1000} value={form.reason} onChange={(e) => set({ reason: e.target.value })} />}
      </ActionForm>
    </Dialog>
  );
}

function CreditDialog({ invoice, onClose }: { invoice: Detail; onClose: () => void }) {
  const { t } = useI18n();
  const write = useWrite<Detail>(['invoices']);
  const [reason, setReason] = useState('');
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const left = (quantity: string, credited: string) => plain((Number(quantity) - Number(credited)).toFixed(3));
  const lines = Object.entries(quantities).filter(([, q]) => Number(q) > 0).map(([lineId, quantity]) => ({ lineId, quantity }));
  return (
    <Dialog title={t('invoice.credit')} onClose={onClose}>
      <ActionForm submit={t('invoice.issueCredit')} onCancel={onClose} onSubmit={async () => {
        await write.mutateAsync(commands.creditInvoice(invoice.id, { reason: reason.trim(), lines }));
        onClose();
      }}>
        <p>{t('invoice.creditHint')}</p>
        {invoice.lines.map((l) => {
          const rest = left(l.quantity, l.creditedQuantity);
          return Number(rest) > 0 && (
            <Field key={l.id} label={<bdi>{l.description}</bdi>} hint={t('invoice.creditLeft', { n: rest })} dir="ltr" inputMode="decimal" pattern={QUANTITY}
              value={quantities[l.id] ?? ''} onChange={(e) => setQuantities({ ...quantities, [l.id]: e.target.value })} />
          );
        })}
        <TextArea label={t('common.reason')} required maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
      </ActionForm>
    </Dialog>
  );
}
