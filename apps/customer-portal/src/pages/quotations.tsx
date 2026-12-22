/** Offers the customer can accept, and the maintenance contracts they have. */
import type { Page, PortalContract, PortalQuotation, PortalQuotationDetail } from '@core-field/shared-types';
import type { ContractState } from '@core-field/validation';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useCommand, useGet } from '../api.js';
import { usePortal } from '../context.js';
import { Badge, Button, Card, Dialog, ErrorNote, Loaded, PageTitle } from '../ui.js';
import { DocumentLines } from './document.js';

const TONES = { sent: 'warn', approved: 'ok', rejected: 'bad' } as const;

function State({ quotation }: { quotation: PortalQuotation }) {
  const { t } = usePortal();
  if (quotation.status === 'sent' && quotation.expired) return <Badge>{t('quotation.expired')}</Badge>;
  return <Badge tone={TONES[quotation.status]}>{t(`quotationStatus.${quotation.status}`)}</Badge>;
}

export function QuotationItems({ items }: { items: PortalQuotation[] }) {
  const { t, day, money } = usePortal();
  return (
    <ul className="plain">
      {items.map((q) => (
        <li key={q.id}>
          <div className="row">
            <Link to={`/quotations/${q.id}`}>{t('quotation.title', { n: q.number })}</Link>
            <strong><bdi dir="ltr">{money(q.total, q.currency)}</bdi></strong>
          </div>
          <div className="hint"><State quotation={q} />{q.validUntil && <> {t('quotation.validUntil')}: {day(q.validUntil)}</>}</div>
        </li>
      ))}
    </ul>
  );
}

export function Quotations() {
  const { t } = usePortal();
  const [cursor, setCursor] = useState<string | null>(null);
  const quotations = useGet<Page<PortalQuotation>>(`/quotations?limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
  return (
    <>
      <PageTitle>{t('nav.quotations')}</PageTitle>
      <Card>
        <Loaded query={quotations}>
          {(page) => (
            <>
              {page.items.length ? <QuotationItems items={page.items} /> : <p className="hint">{t('state.empty')}</p>}
              <div className="actions">
                {cursor && <Button variant="secondary" onClick={() => setCursor(null)}>{t('common.back')}</Button>}
                {page.nextCursor && <Button variant="secondary" onClick={() => setCursor(page.nextCursor)}>{t('history.more')}</Button>}
              </div>
            </>
          )}
        </Loaded>
      </Card>
    </>
  );
}

export function QuotationScreen() {
  const { id = '' } = useParams();
  const { t, day, date } = usePortal();
  const quotation = useGet<PortalQuotationDetail>(`/quotations/${encodeURIComponent(id)}`);
  const [asking, setAsking] = useState<'approve' | 'reject' | null>(null);
  return (
    <Loaded query={quotation}>
      {(data) => (
        <>
          <PageTitle>{t('quotation.title', { n: data.number })}</PageTitle>
          <Card>
            <dl className="facts">
              <dt>{t('job.status')}</dt><dd><State quotation={data} />{data.decidedByYou && <> {t('extra.byYou')}</>}</dd>
              <dt>{t('quotation.sent')}</dt><dd>{date(data.sentAt)}</dd>
              {data.revision > 1 && <><dt>{t('quotation.revision')}</dt><dd><bdi dir="ltr">{data.revision}</bdi></dd></>}
              {data.validUntil && <><dt>{t('quotation.validUntil')}</dt><dd>{day(data.validUntil)}</dd></>}
            </dl>
            {data.notes && <p className="lines" dir="auto">{data.notes}</p>}
            {data.jobId && <Link to={`/jobs/${data.jobId}`}>{t('quotation.job')}</Link>}
          </Card>
          <DocumentLines document={data} />
          {data.lines.some((line) => line.taxName) && <p className="hint">{t('quotation.notTaxInvoice')}</p>}
          {data.canDecide && (
            <div className="actions">
              <Button onClick={() => setAsking('approve')}>{t('extra.approve')}</Button>
              <Button variant="secondary" onClick={() => setAsking('reject')}>{t('extra.reject')}</Button>
            </div>
          )}
          {asking && <Decide quotation={data} decision={asking} onClose={() => setAsking(null)} />}
        </>
      )}
    </Loaded>
  );
}

/** The total is shown again: what is agreed to is the revision that was read. */
function Decide({ quotation, decision, onClose }: { quotation: PortalQuotationDetail; decision: 'approve' | 'reject'; onClose: () => void }) {
  const { t, money } = usePortal();
  const command = useCommand();
  const [note, setNote] = useState('');
  const approving = decision === 'approve';
  return (
    <Dialog title={t(approving ? 'quotation.approveTitle' : 'quotation.rejectTitle')} onClose={onClose}>
      <p>{t(approving ? 'quotation.approveText' : 'quotation.rejectText', { amount: money(quotation.total, quotation.currency), n: quotation.number })}</p>
      <form onSubmit={(event) => {
        event.preventDefault();
        command.mutate(
          { path: `/quotations/${quotation.id}/${decision}`, body: { version: quotation.version, ...(note.trim() ? { note: note.trim() } : {}) } },
          { onSuccess: onClose },
        );
      }}>
        <label className="field">
          {t('extra.note')}
          <textarea dir="auto" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <ErrorNote error={command.error} />
        <div className="actions">
          <Button type="submit" disabled={command.isPending}>{t(approving ? 'extra.confirmApprove' : 'extra.confirmReject')}</Button>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
        </div>
      </form>
    </Dialog>
  );
}

const CONTRACT_TONES: Record<ContractState, 'neutral' | 'ok' | 'warn' | 'bad'> = {
  upcoming: 'neutral', active: 'ok', used_up: 'warn', ended: 'neutral', cancelled: 'bad',
};

export function Contracts() {
  const { t, day } = usePortal();
  const contracts = useGet<PortalContract[]>('/contracts');
  return (
    <>
      <PageTitle>{t('nav.contracts')}</PageTitle>
      <Loaded query={contracts}>
        {(rows) => (rows.length ? rows.map((c) => (
          <Card key={c.id} title={<bdi>{c.name}</bdi>} actions={<Badge tone={CONTRACT_TONES[c.state]}>{t(`contractState.${c.state}`)}</Badge>}>
            <dl className="facts">
              <dt>{t('contract.number')}</dt><dd><bdi dir="ltr">#{c.number}</bdi></dd>
              <dt>{t('contract.period')}</dt><dd>{day(c.startsOn)} – {day(c.endsOn)}</dd>
              <dt>{t('contract.visits')}</dt><dd>{t('contract.visitsUsed', { used: c.visitsUsed, total: c.visitsTotal })}</dd>
              {c.nextVisitOn && <><dt>{t('contract.nextVisit')}</dt><dd>{day(c.nextVisitOn)}</dd></>}
            </dl>
          </Card>
        )) : <Card><p className="hint">{t('state.empty')}</p></Card>)}
      </Loaded>
      <p><Link to="/requests">{t('contract.renew')}</Link></p>
    </>
  );
}
