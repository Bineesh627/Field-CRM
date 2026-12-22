import type { Quotation, QuotationDetail as Detail, QuotationRevision } from '@core-field/shared-types';
import { QUOTATION_STATUSES } from '@core-field/validation';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { commands, useInvoices, useQuotation, useQuotations, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import {
  Badge, Button, Card, DataTable, ErrorNote, Field, FilterBar, Loaded, Ltr, PageHeader, Pager, Select,
} from '../ui/index.js';
import { useDebounced, useListState } from '../ui/list-state.js';
import { DocumentDialog, DocumentLines, ReasonDialog, taxesOf, useMoney } from './commercial.js';
import { InvoiceBadge } from './invoices.js';

const TONES: Record<QuotationRevision['status'], string> = {
  draft: 'neutral', sent: 'pending', approved: 'approved', rejected: 'rejected', superseded: 'neutral',
};

function QuotationBadge({ quote }: { quote: Quotation }) {
  const { t } = useI18n();
  return quote.expired
    ? <Badge tone="danger">{t('quotation.expired')}</Badge>
    : <Badge tone={TONES[quote.status]}>{t(`quotationStatus.${quote.status}`)}</Badge>;
}

export function QuotationList() {
  const { t } = useI18n();
  const { can, formatDay } = useSession();
  const money = useMoney();
  const navigate = useNavigate();
  const list = useListState({ sort: '', order: 'desc' });
  const { limit, cursor } = list.params();
  const quotes = useQuotations({ q: useDebounced(list.get('q')), status: list.get('status'), limit, cursor });
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader title={t('nav.quotations')} actions={can('quotation.draft') && <Button onClick={() => setCreating(true)}>{t('quotation.new')}</Button>} />
      <Card>
        <FilterBar>
          <Field label={t('doc.search')} type="search" value={list.get('q')} onChange={(e) => list.set({ q: e.target.value })} />
          <Select label={t('common.status')} value={list.get('status')} placeholder={t('common.all')} onChange={(e) => list.set({ status: e.target.value })}
            options={QUOTATION_STATUSES.map((s) => [s, t(`quotationStatus.${s}`)])} />
        </FilterBar>
        <Loaded query={quotes}>
          {(page) => (
            <>
              <DataTable<Quotation>
                caption={t('nav.quotations')}
                rows={page.items}
                rowKey={(q) => q.id}
                empty={list.get('q') || list.get('status') ? t('state.noMatches') : undefined}
                columns={[
                  { header: t('quotation.number'), cell: (q) => <Link to={`/quotations/${q.id}`}><Ltr>#{q.number}</Ltr></Link> },
                  { header: t('customer.pick'), cell: (q) => <bdi>{q.customerName}</bdi> },
                  { header: t('quotation.revision'), cell: (q) => <Ltr>{q.revision}</Ltr> },
                  { header: t('doc.total'), cell: (q) => <Ltr>{money(q.total, q.currency)}</Ltr> },
                  { header: t('quotation.validUntil'), cell: (q) => (q.validUntil ? formatDay(q.validUntil) : '—') },
                  { header: t('common.status'), cell: (q) => <QuotationBadge quote={q} /> },
                ]}
              />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {creating && <DocumentDialog kind="quotation" onClose={() => setCreating(false)} onSaved={(id) => void navigate(`/quotations/${id}`)} />}
    </>
  );
}

export function QuotationDetail() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const quote = useQuotation(id);
  return (
    <Loaded query={quote}>
      {(data) => (
        <>
          <PageHeader title={t('quotation.numbered', { n: data.number })} back={['/quotations', t('nav.quotations')]} />
          <QuotationView quote={data} />
        </>
      )}
    </Loaded>
  );
}

function QuotationView({ quote }: { quote: Detail }) {
  const { t } = useI18n();
  const { me, can, formatDay, formatDateTime } = useSession();
  const navigate = useNavigate();
  const write = useWrite<Detail>(['quotations']);
  const invoice = useWrite<{ id: string }>(['invoices', 'quotations']);
  const [open, setOpen] = useState<'edit' | 'approve' | 'reject' | null>(null);
  const current = quote.revisions[0]!;
  const step = (action: 'send' | 'revise') => write.mutate(commands.quotationStep(quote.id, action, { version: quote.version }));
  const busy = write.isPending || invoice.isPending;
  return (
    <div className="columns">
      <div>
        {quote.revisions.map((r, i) => (
          <Card key={r.revision} title={t('quotation.revisionTitle', { n: r.revision })} actions={<Badge tone={TONES[r.status]}>{t(`quotationStatus.${r.status}`)}</Badge>}>
            <DocumentLines lines={r.lines} totals={r} taxes={taxesOf(r.lines)} />
            {r.lines.some((l) => l.taxRateId !== null) && <p className="hint">{t('quotation.notTaxInvoice')}</p>}
            {r.notes && <p dir="auto">{r.notes}</p>}
            {i > 0 && r.sentAt && <p className="hint">{t('quotation.sentOn', { when: formatDateTime(r.sentAt) })}</p>}
          </Card>
        ))}
      </div>
      <div>
        <Card title={t('customer.details')}>
          <p><QuotationBadge quote={quote} /></p>
          <dl className="facts">
            <dt>{t('customer.pick')}</dt>
            <dd>{can('customer.view') ? <Link to={`/customers/${quote.customerId}`}><bdi>{quote.customerName}</bdi></Link> : <bdi>{quote.customerName}</bdi>}</dd>
            {quote.jobId && can('job.view') && <><dt>{t('job.number')}</dt><dd><Link to={`/jobs/${quote.jobId}`}>{t('common.open')}</Link></dd></>}
            <dt>{t('quotation.validUntil')}</dt><dd>{current.validUntil ? formatDay(current.validUntil) : '—'}</dd>
            {current.sentAt && <><dt>{t('quotation.sent')}</dt><dd>{formatDateTime(current.sentAt)}</dd></>}
            {current.decidedAt && (
              <>
                <dt>{t('quotation.decided')}</dt>
                <dd>
                  {formatDateTime(current.decidedAt)} · {current.decidedBy === 'customer' ? t('quotation.byCustomer') : <bdi>{current.decidedByName}</bdi>}
                  {current.decisionNote && <div dir="auto">{current.decisionNote}</div>}
                </dd>
              </>
            )}
          </dl>
          <div className="form-actions">
            {quote.status === 'draft' && can('quotation.draft') && <Button variant="secondary" onClick={() => setOpen('edit')}>{t('common.edit')}</Button>}
            {quote.status === 'draft' && can('quotation.edit') && <Button disabled={busy} onClick={() => step('send')}>{t('quotation.send')}</Button>}
            {quote.status === 'sent' && can('quotation.approve') && <Button onClick={() => setOpen('approve')}>{t('job.approve')}</Button>}
            {quote.status === 'sent' && can('quotation.approve') && <Button variant="danger" onClick={() => setOpen('reject')}>{t('job.reject')}</Button>}
            {(quote.status === 'sent' || quote.status === 'rejected') && can('quotation.edit') && <Button variant="secondary" disabled={busy} onClick={() => step('revise')}>{t('quotation.revise')}</Button>}
            {quote.status === 'approved' && !quote.invoiceId && can('invoice.edit') && (
              <Button disabled={busy} onClick={() => invoice.mutate(commands.createDocument('invoice', { quotationId: quote.id }), { onSuccess: (made) => void navigate(`/invoices/${made.id}`) })}>
                {t('quotation.makeInvoice')}
              </Button>
            )}
            {quote.invoiceId && can('invoice.view') && <Link to={`/invoices/${quote.invoiceId}`}>{t('quotation.openInvoice')}</Link>}
          </div>
          {quote.status === 'draft' && can('quotation.edit') && <p className="hint">{t('quotation.sendHint')}</p>}
          <ErrorNote error={write.error ?? invoice.error} />
        </Card>
      </div>
      {open === 'edit' && (
        <DocumentDialog kind="quotation" customer={[quote.customerId, quote.customerName]} onClose={() => setOpen(null)}
          draft={{ id: quote.id, version: quote.version, day: current.validUntil, notes: current.notes, lines: current.lines }} />
      )}
      {(open === 'approve' || open === 'reject') && (
        <ReasonDialog title={t(open === 'approve' ? 'quotation.recordApproval' : 'quotation.recordRejection')} hint={t('quotation.decideHint', { name: me.user.name })}
          label={t('quotation.note')} required={false} submit={t(open === 'approve' ? 'job.approve' : 'job.reject')} onClose={() => setOpen(null)}
          onSubmit={(note) => write.mutateAsync(commands.quotationStep(quote.id, open, { version: quote.version, ...(note ? { note } : {}) }))} />
      )}
    </div>
  );
}

/** The quotations and invoices of a customer, or of one job. */
export function MoneyCard({ customer, jobId, archived }: { customer: [id: string, name: string]; jobId?: string; archived?: boolean }) {
  const { t } = useI18n();
  const { can } = useSession();
  const money = useMoney();
  const navigate = useNavigate();
  const filter = jobId ? { jobId } : { customerId: customer[0] };
  const quotes = useQuotations({ ...filter, limit: 20 }, can('quotation.view'));
  const invoices = useInvoices({ ...filter, limit: 20 }, can('invoice.view'));
  const [creating, setCreating] = useState<'quotation' | 'invoice' | null>(null);
  if (!can('quotation.view') && !can('invoice.view')) return null;
  return (
    <Card title={t('money.title')} actions={!archived && (
      <>
        {can('quotation.draft') && <Button variant="secondary" onClick={() => setCreating('quotation')}>{t('quotation.new')}</Button>}
        {can('invoice.edit') && <Button variant="secondary" onClick={() => setCreating('invoice')}>{t('invoice.new')}</Button>}
      </>
    )}>
      <ErrorNote error={quotes.error ?? invoices.error} />
      {!quotes.data?.items.length && !invoices.data?.items.length && <p className="state">{t('state.empty')}</p>}
      <ul className="plain">
        {(quotes.data?.items ?? []).map((q) => (
          <li key={q.id} className="row"><Link to={`/quotations/${q.id}`}>{t('quotation.numbered', { n: q.number })}</Link><Ltr>{money(q.total, q.currency)}</Ltr><QuotationBadge quote={q} /></li>
        ))}
        {(invoices.data?.items ?? []).map((i) => (
          <li key={i.id} className="row">
            <Link to={`/invoices/${i.id}`}>{i.number ? t('invoice.numbered', { n: i.number }) : t('invoice.draft')}</Link><Ltr>{money(i.total, i.currency)}</Ltr><InvoiceBadge state={i.state} />
          </li>
        ))}
      </ul>
      {creating && (
        <DocumentDialog kind={creating} customer={customer} {...(jobId ? { jobId } : {})} onClose={() => setCreating(null)}
          onSaved={(id) => void navigate(`/${creating}s/${id}`)} />
      )}
    </Card>
  );
}
