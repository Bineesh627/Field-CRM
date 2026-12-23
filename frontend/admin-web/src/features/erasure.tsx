/** Erasing a customer: what goes, what stays, the seven days in which it can be cancelled, and holds. */
import type { CustomerErasure, ErasureRequest } from '@core-field/shared-types';
import { ERASURE_WAIT_DAYS } from '@core-field/validation';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { commands, useErasure, useErasures, useSettings, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { ActionForm, Badge, Button, Card, Checkbox, Dialog, Empty, ErrorNote, Loaded, TextArea } from '../ui/index.js';

const TONES: Record<ErasureRequest['status'], string> = { waiting: 'high', cancelled: 'neutral', refused: 'danger', erasing: 'high', completed: 'ok' };

export function ErasureCard({ customerId, shownErased }: { customerId: string; shownErased: boolean }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const erasure = useErasure(customerId);
  // Erased between the two requests of this page: the rest of it still shows the details.
  const outdated = erasure.data?.erased === true && !shownErased;
  useEffect(() => {
    if (outdated) void client.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'erasure' });
  }, [outdated, client]);
  return <Card title={t('erasure.title')}><Loaded query={erasure}>{(data) => <View customerId={customerId} erasure={data} />}</Loaded></Card>;
}

function View({ customerId, erasure }: { customerId: string; erasure: CustomerErasure }) {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const write = useWrite<CustomerErasure>(['erasure', 'customers']);
  const [open, setOpen] = useState<'erase' | 'hold' | null>(null);
  const [reason, setReason] = useState('');
  const { request, hold } = erasure;
  const waiting = request?.status === 'waiting';
  const blocked = erasure.openJobs + erasure.unsettledInvoices > 0;
  const close = () => { setOpen(null); setReason(''); };

  if (erasure.erased) {
    return (
      <>
        <p>{t(request?.status === 'completed' ? 'erasure.done' : 'erasure.filesLeft')}</p>
        {request?.erasedAt && <p className="hint">{t('erasure.requestedBy')} <bdi>{request.requestedBy}</bdi>, {formatDateTime(request.erasedAt)}</p>}
      </>
    );
  }
  return (
    <>
      <ErrorNote error={write.error} />
      {hold && (
        <div className="alert info">
          <strong>{t('erasure.onHold')}</strong> <span className="lines" dir="auto">{hold.reason}</span>
          <div className="hint"><bdi>{hold.placedBy}</bdi>, {formatDateTime(hold.placedAt)}</div>
        </div>
      )}
      {waiting && (
        <p className="alert error" role="status">{t('erasure.waiting', { when: formatDateTime(request.eraseAfter), who: request.requestedBy })}</p>
      )}
      {request?.status === 'refused' && <p className="alert info">{t(`erasure.refused.${request.refusal!}`)}</p>}
      {!waiting && !hold && !request && <p className="hint">{t('erasure.intro')}</p>}
      {blocked && <p className="hint">{t('erasure.blocked', { jobs: erasure.openJobs, invoices: erasure.unsettledInvoices })}</p>}
      <div className="form-actions">
        {waiting && <Button onClick={() => write.mutate(commands.cancelErasure(customerId))}>{t('erasure.cancel')}</Button>}
        {!waiting && !hold && <Button variant="danger" disabled={blocked} onClick={() => setOpen('erase')}>{t('erasure.start')}</Button>}
        {hold
          ? <Button variant="secondary" onClick={() => write.mutate(commands.liftHold(customerId))}>{t('erasure.lift')}</Button>
          : <Button variant="secondary" onClick={() => setOpen('hold')}>{t('erasure.hold')}</Button>}
      </div>
      {open === 'erase' && <EraseDialog erasure={erasure} onClose={close} onSubmit={() => write.mutateAsync(commands.requestErasure(customerId))} />}
      {open === 'hold' && (
        <Dialog title={t('erasure.hold')} onClose={close}>
          <ActionForm submit={t('erasure.hold')} onCancel={close} onSubmit={async () => {
            await write.mutateAsync(commands.placeHold(customerId, reason.trim()));
            close();
          }}>
            <p>{t(waiting ? 'erasure.holdCancels' : 'erasure.holdHint')}</p>
            <TextArea label={t('common.reason')} required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </ActionForm>
        </Dialog>
      )}
    </>
  );
}

function EraseDialog({ erasure: { goes, stays, sameDetails }, onClose, onSubmit }: { erasure: CustomerErasure; onClose: () => void; onSubmit: () => Promise<unknown> }) {
  const { t } = useI18n();
  const [sure, setSure] = useState(false);
  const settings = useSettings();
  return (
    <Dialog title={t('erasure.start')} onClose={onClose}>
      <ActionForm submit={t('erasure.request')} onCancel={onClose} onSubmit={async () => { await onSubmit(); onClose(); }}>
        <p>{t('erasure.when', { days: ERASURE_WAIT_DAYS })}</p>
        <h3>{t('erasure.goes')}</h3>
        <p>{t('erasure.goesText')}</p>
        <Counts of={goes} />
        <h3>{t('erasure.stays')}</h3>
        <p>{t('erasure.staysText')}</p>
        <Counts of={stays} />
        {settings.data && (
          <p>{settings.data.invoiceBuyerYears === null ? t('erasure.buyerKept') : t('erasure.buyerYears', { years: settings.data.invoiceBuyerYears })}</p>
        )}
        <h3>{t('erasure.outOfReach')}</h3>
        <ul>
          {(['backups', 'phones', 'whatsapp', 'ai', 'others'] as const).map((what) => <li key={what}>{t(`erasure.outOfReach.${what}`)}</li>)}
        </ul>
        {sameDetails > 0 && <p className="alert info">{t('erasure.sameDetails', { count: sameDetails })}</p>}
        <Checkbox label={t('erasure.sure')} required checked={sure} onChange={(e) => setSure(e.target.checked)} />
      </ActionForm>
    </Dialog>
  );
}

function Counts({ of }: { of: CustomerErasure['goes'] | CustomerErasure['stays'] }) {
  const { t } = useI18n();
  return (
    <dl className="facts">
      {(Object.entries(of) as Array<[keyof CustomerErasure['goes'] | keyof CustomerErasure['stays'], number]>).filter(([, n]) => n > 0).map(([what, n]) => (
        <div key={what} style={{ display: 'contents' }}><dt>{t(`erasure.count.${what}`)}</dt><dd>{n}</dd></div>
      ))}
    </dl>
  );
}

/** Every request of the company, on the privacy page of the settings. */
export function ErasureList() {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const erasures = useErasures();
  return (
    <Card title={t('erasure.list')}>
      <Loaded query={erasures}>
        {(page) => (page.items.length ? (
          <>
            <ul className="plain">
              {page.items.map((r) => (
                <li key={r.id}>
                  <Link to={`/customers/${r.customerId}`}>{r.customerName === '—' ? t('erasure.nameless') : <bdi>{r.customerName}</bdi>}</Link>{' '}
                  <Badge tone={TONES[r.status]}>{t(`erasure.status.${r.status}`)}</Badge>
                  <div className="hint">
                    {t('erasure.requestedBy')} <bdi>{r.requestedBy}</bdi>, {formatDateTime(r.requestedAt)}
                    {r.status === 'waiting' && <> · {t('erasure.dueAt')} {formatDateTime(r.eraseAfter)}</>}
                    {r.erasedAt && <> · {t('erasure.erasedAt')} {formatDateTime(r.erasedAt)}</>}
                  </div>
                </li>
              ))}
            </ul>
            {page.nextCursor && <p className="alert info">{t('erasure.truncated')}</p>}
          </>
        ) : <Empty />)}
      </Loaded>
    </Card>
  );
}
