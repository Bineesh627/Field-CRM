/** Asking for service or a renewal, and seeing what came of it. */
import type { Page, PortalAsset, PortalTicket } from '@core-field/shared-types';
import { TICKET_CATEGORIES, type TicketCategory } from '@core-field/validation';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useCommand, useGet } from '../api.js';
import { usePortal } from '../context.js';
import { Badge, Button, Card, ErrorNote, Loaded, PageTitle } from '../ui.js';

const EMPTY = { category: 'service' as TicketCategory, subject: '', description: '', preferredOn: '', assetId: '' };

export function Requests() {
  const { t, date, day } = usePortal();
  const [search, setSearch] = useSearchParams();
  const aboutJob = search.get('job');
  const assets = useGet<PortalAsset[]>('/assets');
  const mine = useGet<Page<PortalTicket>>('/requests?limit=50', { live: true });
  const command = useCommand();
  const [form, setForm] = useState(EMPTY);
  const [sent, setSent] = useState(false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => {
    setSent(false);
    setForm({ ...form, [key]: e.target.value });
  };
  return (
    <>
      <PageTitle>{t('nav.requests')}</PageTitle>
      <Card title={t('requests.new')}>
        <form onSubmit={(event) => {
          event.preventDefault();
          const { preferredOn, assetId, ...rest } = form;
          command.mutate({
            path: '/requests',
            body: {
              ...rest,
              ...(preferredOn ? { preferredOn } : {}),
              ...(assetId ? { assetId } : {}),
              ...(aboutJob ? { jobId: aboutJob } : {}),
            },
          }, {
            onSuccess: () => {
              setForm(EMPTY);
              setSent(true);
              setSearch({}, { replace: true });
            },
          });
        }}>
          {aboutJob && <p className="hint">{t('requests.aboutJob', { n: search.get('n') ?? '' })}</p>}
          <label className="field">
            {t('requests.category')}
            <select value={form.category} onChange={set('category')}>
              {TICKET_CATEGORIES.map((category) => <option key={category} value={category}>{t(`ticket.${category}`)}</option>)}
            </select>
          </label>
          <label className="field">
            {t('requests.subject')}
            <input dir="auto" required maxLength={200} value={form.subject} onChange={set('subject')} />
          </label>
          <label className="field">
            {t('requests.description')}
            <textarea dir="auto" rows={4} required maxLength={4000} value={form.description} onChange={set('description')} />
          </label>
          <label className="field">
            {t('requests.preferred')}
            <input type="date" dir="ltr" value={form.preferredOn} onChange={set('preferredOn')} />
          </label>
          {!!assets.data?.length && (
            <label className="field">
              {t('requests.equipment')}
              <select value={form.assetId} onChange={set('assetId')}>
                <option value="">{t('requests.none')}</option>
                {assets.data.map((asset) => <option key={asset.id} value={asset.id}>{`${asset.code} ${asset.name}`}</option>)}
              </select>
            </label>
          )}
          <ErrorNote error={command.error} />
          {sent && <p role="status">{t('requests.sent')}</p>}
          <Button type="submit" disabled={command.isPending}>{t('requests.send')}</Button>
        </form>
      </Card>
      <Card title={t('requests.mine')}>
        <Loaded query={mine}>
          {(page) => (page.items.length ? (
            <ul className="plain">
              {page.items.map((ticket) => (
                <li key={ticket.id}>
                  <div className="row">
                    <strong dir="auto">{ticket.subject}</strong>
                    <Badge tone={ticket.status === 'resolved' ? 'ok' : 'neutral'}>{t(`ticketStatus.${ticket.status}`)}</Badge>
                  </div>
                  <div className="hint">
                    <bdi dir="ltr">#{ticket.number}</bdi> · {t(`ticket.${ticket.category}`)} · {date(ticket.openedAt)}
                    {ticket.preferredOn && <> · {day(ticket.preferredOn)}</>}
                    {ticket.assetName && <> · <bdi>{ticket.assetName}</bdi></>}
                  </div>
                  <div dir="auto">{ticket.description}</div>
                  {ticket.response && <p className="reply"><strong>{t('requests.reply')}:</strong> <bdi>{ticket.response}</bdi></p>}
                </li>
              ))}
            </ul>
          ) : <p className="hint">{t('state.empty')}</p>)}
        </Loaded>
      </Card>
    </>
  );
}
