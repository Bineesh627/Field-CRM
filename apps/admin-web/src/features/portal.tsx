/** What staff do about the customer portal: give and withdraw access, and answer requests. */
import type { IssuedPortalLink, PortalLink, ServiceRequest } from '@core-field/shared-types';
import {
  PORTAL_LINK_DEFAULT_DAYS, PORTAL_LINK_MAX_DAYS, TICKET_MOVES, TICKET_STATUSES, type TicketStatus,
} from '@core-field/validation';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { commands, usePortalLinks, useServiceRequests, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import {
  ActionForm, Badge, Button, Card, DataTable, Dialog, Empty, ErrorNote, Field, FilterBar, Loaded, Ltr, PageHeader, Pager,
  Select, TextArea,
} from '../ui/index.js';
import { useListState } from '../ui/list-state.js';

const LINK_TONES = { active: 'approved', expired: 'neutral', revoked: 'rejected' } as const;

export function PortalAccessCard({ customerId, email, archived }: {
  customerId: string;
  email: string | null;
  archived: boolean;
}) {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const links = usePortalLinks(customerId, true);
  const write = useWrite(['portal-links']);
  const [issuing, setIssuing] = useState(false);
  return (
    <Card title={t('portal.access')} actions={!archived && <Button variant="secondary" onClick={() => setIssuing(true)}>{t('portal.newLink')}</Button>}>
      <p className="hint">{t('portal.accessHint')}</p>
      <ErrorNote error={write.error} />
      <Loaded query={links}>
        {(rows) => (rows.length ? (
          <ul className="plain">
            {rows.map((link: PortalLink) => (
              <li key={link.id}>
                <div className="row">
                  <span>
                    <Badge tone={LINK_TONES[link.state]}>{t(`portal.state.${link.state}`)}</Badge>{' '}
                    {t('portal.expires', { when: formatDateTime(link.expiresAt) })}
                  </span>
                  {link.state === 'active' && (
                    <Button variant="link" disabled={write.isPending} onClick={() => write.mutate(commands.revokePortalLink(link.id))}>
                      {t('portal.revoke')}
                    </Button>
                  )}
                </div>
                <div className="hint">
                  <bdi>{link.createdBy}</bdi> · {formatDateTime(link.createdAt)}
                  {link.sentTo && <> · <Ltr>{link.sentTo}</Ltr></>}
                  {' · '}
                  {link.lastUsedAt ? t('portal.lastUsed', { when: formatDateTime(link.lastUsedAt) }) : t('portal.neverUsed')}
                </div>
              </li>
            ))}
          </ul>
        ) : <Empty />)}
      </Loaded>
      {issuing && <IssueLinkDialog customerId={customerId} email={email} onClose={() => setIssuing(false)} />}
    </Card>
  );
}

function IssueLinkDialog({ customerId, email, onClose }: { customerId: string; email: string | null; onClose: () => void }) {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const write = useWrite<IssuedPortalLink>(['portal-links']);
  const [delivery, setDelivery] = useState<'copy' | 'email'>(email ? 'email' : 'copy');
  const [days, setDays] = useState(String(PORTAL_LINK_DEFAULT_DAYS));
  const [issued, setIssued] = useState<IssuedPortalLink | null>(null);
  const [copied, setCopied] = useState(false);
  return (
    <Dialog title={t('portal.newLink')} onClose={onClose}>
      {issued ? (
        <>
          {issued.url ? (
            <>
              <p>{t('portal.urlOnce', { when: formatDateTime(issued.expiresAt) })}</p>
              <Field label={t('portal.url')} readOnly type="url" value={issued.url} onFocus={(e) => e.target.select()} />
              <div className="form-actions">
                <Button onClick={() => void navigator.clipboard?.writeText(issued.url!).then(() => setCopied(true))}>
                  {t(copied ? 'portal.copied' : 'portal.copy')}
                </Button>
                <Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>
              </div>
            </>
          ) : <p role="status">{t('portal.emailed', { email: issued.sentTo ?? '' })}</p>}
        </>
      ) : (
        <ActionForm submit={t('portal.create')} onCancel={onClose} onSubmit={async () => {
          setIssued(await write.mutateAsync(commands.issuePortalLink(customerId, { delivery, days: Number(days) })));
        }}>
          <Select label={t('portal.delivery')} value={delivery} onChange={(e) => setDelivery(e.target.value as 'copy' | 'email')}
            options={[...(email ? [['email', t('portal.delivery.email')] as const] : []), ['copy', t('portal.delivery.copy')] as const]} />
          <Field label={t('portal.days')} type="number" required min={1} max={PORTAL_LINK_MAX_DAYS} value={days} onChange={(e) => setDays(e.target.value)} />
        </ActionForm>
      )}
    </Dialog>
  );
}

const TICKET_TONES: Record<TicketStatus, string> = {
  open: 'pending', assigned: 'pending', in_progress: 'pending', waiting_customer: 'pending',
  resolved: 'approved', closed: 'neutral',
};

/** Service and renewal requests that customers have sent from the portal. */
export function ServiceRequestList() {
  const { t } = useI18n();
  const { can, formatDateTime, formatDay } = useSession();
  const list = useListState({ sort: '', order: 'desc' });
  const { limit, cursor } = list.params();
  const requests = useServiceRequests({ status: list.get('status'), limit, cursor });
  const [answering, setAnswering] = useState<ServiceRequest | null>(null);
  return (
    <>
      <PageHeader title={t('nav.requests')} />
      <Card>
        <FilterBar>
          <Select label={t('common.status')} value={list.get('status')} placeholder={t('common.all')} onChange={(e) => list.set({ status: e.target.value })}
            options={TICKET_STATUSES.map((s) => [s, t(`ticketStatus.${s}`)])} />
        </FilterBar>
        <Loaded query={requests}>
          {(page) => (
            <>
              <DataTable<ServiceRequest>
                caption={t('nav.requests')}
                rows={page.items}
                rowKey={(r) => r.id}
                empty={list.get('status') ? t('state.noMatches') : undefined}
                columns={[
                  { header: t('requests.number'), cell: (r) => <Ltr>{r.number}</Ltr> },
                  {
                    header: t('customer.pick'),
                    cell: (r) => (can('customer.view') ? <Link to={`/customers/${r.customerId}`}><bdi>{r.customerName}</bdi></Link> : <bdi>{r.customerName}</bdi>),
                  },
                  { header: t('requests.category'), cell: (r) => t(`ticket.${r.category}`) },
                  { header: t('requests.subject'), cell: (r) => <span dir="auto">{r.subject}</span> },
                  { header: t('common.date'), cell: (r) => formatDateTime(r.openedAt) },
                  { header: t('requests.preferred'), cell: (r) => (r.preferredOn ? formatDay(r.preferredOn) : '—') },
                  { header: t('common.status'), cell: (r) => <Badge tone={TICKET_TONES[r.status]}>{t(`ticketStatus.${r.status}`)}</Badge> },
                  {
                    header: t('requests.answer'),
                    cell: (r) => (
                      <Button variant="link" aria-label={`${t('requests.open')} ${r.number}`} onClick={() => setAnswering(r)}>{t('requests.open')}</Button>
                    ),
                  },
                ]}
              />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {answering && <RequestDialog request={answering} onClose={() => setAnswering(null)} />}
    </>
  );
}

function RequestDialog({ request, onClose }: { request: ServiceRequest; onClose: () => void }) {
  const { t } = useI18n();
  const write = useWrite(['service-requests']);
  const [status, setStatus] = useState<TicketStatus>(request.status);
  const [response, setResponse] = useState(request.response ?? '');
  const open = request.status !== 'closed';
  return (
    <Dialog title={`${t(`ticket.${request.category}`)} ${request.number}`} onClose={onClose}>
      <p><strong dir="auto">{request.subject}</strong></p>
      <p dir="auto">{request.description}</p>
      {request.assetName && <p className="hint">{t('job.equipment')}: <bdi>{request.assetName}</bdi></p>}
      {request.jobId && <p><Link to={`/jobs/${request.jobId}`}>{t('requests.aboutJob')}</Link></p>}
      {open ? (
        <ActionForm submit={t('common.save')} onCancel={onClose} onSubmit={async () => {
          await write.mutateAsync(commands.updateServiceRequest(request.id, {
            version: request.version, status, ...(response.trim() ? { response: response.trim() } : {}),
          }));
          onClose();
        }}>
          <Select label={t('common.status')} value={status} onChange={(e) => setStatus(e.target.value as TicketStatus)}
            options={[request.status, ...TICKET_MOVES[request.status]].map((s) => [s, t(`ticketStatus.${s}`)])} />
          <TextArea label={t('requests.response')} hint={t('requests.responseHint')} maxLength={2000} value={response} onChange={(e) => setResponse(e.target.value)} />
        </ActionForm>
      ) : request.response && <p dir="auto">{request.response}</p>}
    </Dialog>
  );
}
