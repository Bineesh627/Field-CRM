/** WhatsApp conversations: who waits for an answer, what was said, and writing back. */
import type { Conversation, Message } from '@core-field/shared-types';
import { isServiceTemplate, MAX_MESSAGE_LENGTH } from '@core-field/validation';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { commands, type Recipient, useConsents, useConversation, useConversations, useMessages, useTemplates, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import {
  ActionForm, Badge, Button, Card, Checkbox, DataTable, Dialog, Empty, ErrorNote, Field, FilterBar, Loaded, Ltr, PageHeader, Pager, Select, TextArea,
} from '../ui/index.js';
import { useDebounced, useListState } from '../ui/list-state.js';
import { ConsentCard } from './consent.js';
import { CustomerPicker } from './shared.js';

const TONES: Record<string, string> = { queued: 'pending', sending: 'pending', sent: 'neutral', delivered: 'ok', read: 'ok', failed: 'danger' };

function Who({ c }: { c: Conversation }) {
  const { t } = useI18n();
  return <><bdi>{c.customerName ?? c.profileName ?? t('messages.unknown')}</bdi> {c.phone && <span className="hint"><Ltr>+{c.phone}</Ltr></span>}</>;
}

export function ConversationList() {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const list = useListState({ sort: '', order: 'asc' });
  const { limit, cursor } = list.params();
  const found = useConversations({ q: useDebounced(list.get('q')), waiting: list.get('waiting'), limit, cursor });
  return (
    <>
      <PageHeader title={t('nav.messages')} />
      <Card>
        <FilterBar>
          <Field label={t('common.search')} type="search" value={list.get('q')} onChange={(e) => list.set({ q: e.target.value })} />
          <Checkbox label={t('messages.waitingOnly')} checked={list.get('waiting') === 'true'} onChange={(e) => list.set({ waiting: e.target.checked ? 'true' : '' })} />
        </FilterBar>
        <Loaded query={found}>
          {(page) => (
            <>
              <DataTable<Conversation> caption={t('nav.messages')} rows={page.items} rowKey={(c) => c.id} columns={[
                { header: t('common.name'), cell: (c) => <Link to={`/messages/${c.id}`}><Who c={c} /></Link> },
                { header: t('messages.last'), cell: (c) => <span dir="auto">{c.lastMessage ?? '—'}</span> },
                { header: t('common.date'), cell: (c) => (c.lastMessageAt ? formatDateTime(c.lastMessageAt) : '—') },
                {
                  header: t('common.status'),
                  cell: (c) => (c.optedOut ? <Badge>{t('messages.optedOut')}</Badge>
                    : c.needsPersonSince ? <Badge tone="high">{t('messages.waiting')}</Badge> : c.botState ? <Badge tone="pending">{t('messages.withBot')}</Badge> : null),
                },
              ]} />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
    </>
  );
}

export function ConversationScreen() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const conversation = useConversation(id);
  return (
    <Loaded query={conversation}>
      {(c) => (
        <>
          <PageHeader title={<Who c={c} />} back={['/messages', t('nav.messages')]} />
          <View conversation={c} />
        </>
      )}
    </Loaded>
  );
}

function View({ conversation: c }: { conversation: Conversation }) {
  const { t } = useI18n();
  const { can, formatDateTime } = useSession();
  const messages = useMessages({ contactId: c.id });
  const write = useWrite<Conversation>(['messages']);
  const [linking, setLinking] = useState(false);
  const [customer, setCustomer] = useState('');
  const writes = can('message.send');
  return (
    <div className="columns">
      <div>
        <Card title={t('messages.conversation')}>
          <Loaded query={messages}>{(page) => <Thread messages={page.items} />}</Loaded>
          {writes && !c.optedOut && <Compose to={{ contactId: c.id }} freeUntil={c.replyUntil} />}
          {c.optedOut && <p className="hint">{t('messages.optedOutHint')}</p>}
        </Card>
      </div>
      <div>
        <Card title={t('customer.details')}>
          <dl className="facts">
            <dt>{t('customer.pick')}</dt>
            <dd>{c.customerId && c.customerName ? (can('customer.view') ? <Link to={`/customers/${c.customerId}`}><bdi>{c.customerName}</bdi></Link> : <bdi>{c.customerName}</bdi>) : t('messages.notLinked')}</dd>
            <dt>{t('messages.profile')}</dt><dd><bdi>{c.profileName ?? '—'}</bdi></dd>
            {c.needsPersonSince && <><dt>{t('messages.waiting')}</dt><dd>{formatDateTime(c.needsPersonSince)}</dd></>}
          </dl>
          <ErrorNote error={write.error} />
          {writes && (
            <div className="form-actions">
              {(c.needsPersonSince || c.botState === 'person') && <Button disabled={write.isPending} onClick={() => write.mutate(commands.finishConversation(c.id))}>{t('messages.done')}</Button>}
              <Button variant="secondary" onClick={() => setLinking(true)}>{t(c.customerId ? 'messages.relink' : 'messages.link')}</Button>
            </div>
          )}
        </Card>
        <ConsentCard who={{ contactId: c.id }} />
      </div>
      {linking && (
        <Dialog title={t('messages.link')} onClose={() => setLinking(false)}>
          <ActionForm submit={t('common.save')} onCancel={() => setLinking(false)} onSubmit={async () => {
            await write.mutateAsync(commands.linkConversation(c.id, customer));
            setLinking(false);
          }}>
            <p>{t('messages.linkHint')}</p>
            <CustomerPicker value={customer} onChange={setCustomer} />
          </ActionForm>
        </Dialog>
      )}
    </div>
  );
}

/** Oldest first, as people read. */
function Thread({ messages }: { messages: Message[] }) {
  const { t, label } = useI18n();
  const { can, formatDateTime } = useSession();
  const write = useWrite(['messages']);
  if (!messages.length) return <Empty />;
  return (
    <>
      <ol className="thread" aria-label={t('messages.conversation')}>
        {[...messages].reverse().map((m) => (
          <li key={m.id} className={m.direction}>
            <div className="lines" dir="auto">{m.body ?? t('messages.noText')}</div>
            <div className="hint">
              {formatDateTime(m.at)}
              {m.direction === 'out' && <> · <bdi>{m.sentBy ?? t('messages.bot')}</bdi>{m.origin === 'ai' && <> · {t('messages.fromAi')}</>}</>}
              {m.templateName && <> · <Ltr>{m.templateName}</Ltr></>}
              {m.throttled && <> · {t('messages.throttled')}</>}
              {m.status && <> <Badge tone={TONES[m.status]}>{t(`messageStatus.${m.status}`)}</Badge></>}
            </div>
            {m.status === 'failed' && (
              <div className="hint">
                {m.errorCode && label('sendError', m.errorCode) !== m.errorCode ? label('sendError', m.errorCode) : <span dir="auto">{m.error}</span>}{' '}
                {m.canRetry && can('message.send') && <Button variant="link" disabled={write.isPending} onClick={() => write.mutate(commands.retryMessage(m.id))}>{t('messages.retry')}</Button>}
              </div>
            )}
          </li>
        ))}
      </ol>
      <ErrorNote error={write.error} />
    </>
  );
}

/** Free text while Meta allows it; after that only a template. */
function Compose({ to, freeUntil, onSent }: { to: Recipient; freeUntil: string | null; onSent?: () => void }) {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const write = useWrite(['messages']);
  const templates = useTemplates();
  const consents = useConsents(to);
  const usable = (templates.data ?? []).filter((x) => x.usable);
  const [text, setText] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [values, setValues] = useState<string[]>([]);
  const template = usable.find((x) => x.id === templateId);
  const purpose = template && (isServiceTemplate(template.category) ? 'service' : 'marketing');
  // An answer needs no consent, but offers and news are never an answer.
  const lacking = purpose && consents.data && !(purpose === 'service' && freeUntil) && consents.data[purpose] !== 'granted';
  if (!freeUntil && templates.data && !usable.length) return <p className="hint">{t('messages.noTemplates')}</p>;
  return (
    <ActionForm submit={t('messages.send')} onSubmit={async () => {
      await write.mutateAsync(commands.sendMessage({ ...to, ...(template ? { templateId, parameters: values } : { text: text.trim() }) }));
      setText('');
      setTemplateId('');
      setValues([]);
      onSent?.();
    }}>
      {(usable.length > 0 || !freeUntil) && (
        <Select label={t('messages.template')} required={!freeUntil} value={templateId} placeholder={t(freeUntil ? 'messages.ownText' : 'messages.chooseTemplate')}
          onChange={(e) => { setTemplateId(e.target.value); setValues((usable.find((x) => x.id === e.target.value)?.parameters ?? []).map(() => '')); }}
          options={usable.map((x) => [x.id, `${x.name} (${x.language})`])} />
      )}
      {template ? (
        <>
          <p className="lines hint" dir="auto">{template.body}</p>
          {lacking && <p className="alert info" role="status">{t(`consent.lacking.${purpose}`)}</p>}
          {template.parameters.map((name, i) => (
            <Field key={name} label={t('messages.value', { name })} required maxLength={500} value={values[i] ?? ''} onChange={(e) => setValues(values.map((v, n) => (n === i ? e.target.value : v)))} />
          ))}
        </>
      ) : freeUntil ? (
        <TextArea label={t('messages.text')} required maxLength={MAX_MESSAGE_LENGTH} value={text} onChange={(e) => setText(e.target.value)} hint={t('messages.freeUntil', { time: formatDateTime(freeUntil) })} />
      ) : <p className="hint">{t('messages.templateNeeded')}</p>}
    </ActionForm>
  );
}

/** On the customer's page: everything ever said with them, whichever number they used. */
export function MessageHistoryCard({ customerId, closed = false }: { customerId: string; closed?: boolean }) {
  const { t } = useI18n();
  const { can } = useSession();
  const [writing, setWriting] = useState(false);
  const messages = useMessages({ customerId, limit: 20 });
  const newest = messages.data?.items[0];
  return (
    <Card title={t('messages.history')} actions={
      <>
        {newest && <Link to={`/messages/${newest.contactId}`}>{t('common.open')}</Link>}
        {can('message.send') && !newest && !closed && <Button variant="secondary" onClick={() => setWriting(true)}>{t('messages.write')}</Button>}
      </>
    }>
      <Loaded query={messages}>{(page) => <Thread messages={page.items} />}</Loaded>
      {writing && (
        <Dialog title={t('messages.write')} onClose={() => setWriting(false)}>
          <Compose to={{ customerId }} freeUntil={null} onSent={() => setWriting(false)} />
        </Dialog>
      )}
    </Card>
  );
}
