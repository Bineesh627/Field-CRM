/** What has been billed and what has been paid. The server works out every figure and state. */
import type { Page, PortalInvoice, PortalInvoiceDetail } from '@core-field/shared-types';
import type { InvoiceState } from '@core-field/validation';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useGet } from '../api.js';
import { usePortal } from '../context.js';
import { Badge, Button, Card, Loaded, PageTitle } from '../ui.js';
import { DocumentLines } from './document.js';

const TONES: Record<InvoiceState, 'neutral' | 'ok' | 'warn' | 'bad'> = {
  unpaid: 'warn', part_paid: 'warn', paid: 'ok', overdue: 'bad', credited: 'neutral', void: 'neutral',
  // Drafts are never sent to the portal.
  draft: 'neutral', discarded: 'neutral',
};

export function Invoices() {
  const { t, day, date, money } = usePortal();
  const [cursor, setCursor] = useState<string | null>(null);
  const invoices = useGet<Page<PortalInvoice>>(
    `/invoices?limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
  );
  return (
    <>
      <PageTitle>{t('nav.invoices')}</PageTitle>
      <Card>
        <Loaded query={invoices}>
          {(page) => (
            <>
              {page.items.length ? (
                <ul className="plain">
                  {page.items.map((invoice) => (
                    <li key={invoice.id}>
                      <div className="row">
                        <Link to={`/invoices/${invoice.id}`}>{t('invoice.title', { n: invoice.number })}</Link>
                        <strong><bdi dir="ltr">{money(invoice.total, invoice.currency)}</bdi></strong>
                      </div>
                      <div className="hint">
                        <Badge tone={TONES[invoice.state]}>{t(`invoiceState.${invoice.state}`)}</Badge>{' '}
                        {t('invoice.issued')}: {date(invoice.issuedAt)}
                        {invoice.dueOn && <> · {t('invoice.due')}: {day(invoice.dueOn)}</>}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <p className="hint">{t('state.empty')}</p>}
              {page.nextCursor && <Button variant="secondary" onClick={() => setCursor(page.nextCursor)}>{t('history.more')}</Button>}
            </>
          )}
        </Loaded>
      </Card>
    </>
  );
}

export function InvoiceScreen() {
  const { id = '' } = useParams();
  const { t, day, date, money } = usePortal();
  const invoice = useGet<PortalInvoiceDetail>(`/invoices/${encodeURIComponent(id)}`);
  return (
    <Loaded query={invoice}>
      {(data) => {
        const amount = (value: string) => <bdi dir="ltr">{money(value, data.currency)}</bdi>;
        return (
          <>
            <PageTitle>{t('invoice.title', { n: data.number })}</PageTitle>
            <Card>
              <dl className="facts">
                <dt>{t('job.status')}</dt><dd><Badge tone={TONES[data.state]}>{t(`invoiceState.${data.state}`)}</Badge></dd>
                <dt>{t('invoice.issued')}</dt><dd>{date(data.issuedAt)}</dd>
                {data.dueOn && (<><dt>{t('invoice.due')}</dt><dd>{day(data.dueOn)}</dd></>)}
                <dt>{t('invoice.total')}</dt><dd><strong>{amount(data.total)}</strong></dd>
                <dt>{t('invoice.paid')}</dt><dd>{amount(data.paid)}</dd>
                {Number(data.credited) !== 0 && <><dt>{t('invoice.credited')}</dt><dd>{amount(data.credited)}</dd></>}
                {Number(data.refunded) !== 0 && <><dt>{t('invoice.refunded')}</dt><dd>{amount(data.refunded)}</dd></>}
                <dt>{t('invoice.balance')}</dt><dd><strong>{amount(data.balance)}</strong></dd>
              </dl>
              {data.jobId && <Link to={`/jobs/${data.jobId}`}>{t('job.report')}</Link>}
            </Card>
            <Card>
              <div className="parties">
                {([['invoice.from', data.seller], ['invoice.to', data.buyer]] as const).map(([key, party]) => (
                  <div key={key}><span className="hint">{t(key)}</span><br /><strong><bdi>{party.name}</bdi></strong>{party.details && <p className="lines" dir="auto">{party.details}</p>}</div>
                ))}
              </div>
              {data.notes && <p className="lines" dir="auto">{data.notes}</p>}
            </Card>
            <DocumentLines document={data} />
            <Card title={t('invoice.payments')}>
              {data.payments.length ? (
                <ul className="plain">
                  {data.payments.map((payment, i) => (
                    <li key={i} className="row">
                      <span>{date(payment.paidAt)} · {t(`method.${payment.method}`)}</span>
                      {amount(payment.amount)}
                    </li>
                  ))}
                </ul>
              ) : <p className="hint">{t('invoice.noPayments')}</p>}
            </Card>
            {data.creditNotes.length > 0 && (
              <Card title={t('invoice.creditNotes')}>
                <ul className="plain">
                  {data.creditNotes.map((note) => <li key={note.number} className="row"><span>{t('invoice.creditNote', { n: note.number })} · {date(note.issuedAt)}</span>{amount(note.total)}</li>)}
                </ul>
              </Card>
            )}
            {data.refunds.length > 0 && (
              <Card title={t('invoice.refunds')}>
                <ul className="plain">
                  {data.refunds.map((refund, i) => <li key={i} className="row"><span>{date(refund.refundedAt)} · {t(`method.${refund.method}`)}</span>{amount(refund.amount)}</li>)}
                </ul>
              </Card>
            )}
          </>
        );
      }}
    </Loaded>
  );
}
