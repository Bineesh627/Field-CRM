/** Settings for WhatsApp and AI. Only administrators see them. */
import type { AiSettings, WebhookEvent, WhatsAppChannel, WhatsAppSetup } from '@core-field/shared-types';
import { useState } from 'react';
import { commands, useAiSettings, useDeadEvents, useTemplates, useWhatsApp, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { ActionForm, Badge, Button, Card, Checkbox, DataTable, Dialog, Empty, ErrorNote, Field, Loaded, Ltr, PageHeader } from '../ui/index.js';
import { SettingsTabs } from './settings.js';

export function WhatsAppSettings() {
  const { t } = useI18n();
  const setup = useWhatsApp();
  return (
    <>
      <PageHeader title={t('nav.settings')} />
      <SettingsTabs />
      <Loaded query={setup}>{(data) => (data.configured ? <Channels setup={data} /> : <Card title={t('settings.whatsapp')}><p>{t('whatsapp.notConfigured')}</p></Card>)}</Loaded>
    </>
  );
}

const TONES = { pending: 'pending', active: 'ok', disabled: 'neutral' } as const;
const DIGITS = '[0-9]{5,32}';

function Channels({ setup }: { setup: WhatsAppSetup }) {
  const { t } = useI18n();
  const write = useWrite<WhatsAppChannel>(['whatsapp']);
  const [adding, setAdding] = useState(false);
  const [changing, setChanging] = useState<WhatsAppChannel | null>(null);
  const [form, setForm] = useState({ numberId: '', businessAccountId: '', accessToken: '' });
  const [edit, setEdit] = useState({ accessToken: '', messagesPerMinute: 60, botEnabled: false });
  return (
    <>
      <Card title={t('whatsapp.numbers')} actions={<Button onClick={() => setAdding(true)}>{t('whatsapp.add')}</Button>}>
        <p className="hint">{t('whatsapp.hint')}</p>
        {!setup.channels.length && <Empty />}
        <ul className="plain">
          {setup.channels.map((c) => (
            <li key={c.id}>
              <div className="row">
                <strong><Ltr>{c.displayNumber ?? c.numberId}</Ltr> {c.verifiedName && <bdi>{c.verifiedName}</bdi>}</strong>
                <Badge tone={TONES[c.status]}>{t(`channelStatus.${c.status}`)}</Badge>
              </div>
              <div className="hint">{t(c.botEnabled ? 'whatsapp.botOn' : 'whatsapp.botOff')} · {t('whatsapp.limit', { n: c.messagesPerMinute })}</div>
              {c.problem && <p className="alert error" role="status"><Ltr>{c.problem}</Ltr></p>}
              <div className="form-actions">
                {c.status !== 'active' && <Button disabled={write.isPending} onClick={() => write.mutate(commands.verifyChannel(c.id, c.version))}>{t('whatsapp.verify')}</Button>}
                <Button variant="secondary" onClick={() => { setEdit({ accessToken: '', messagesPerMinute: c.messagesPerMinute, botEnabled: c.botEnabled }); setChanging(c); }}>{t('common.edit')}</Button>
                {c.status === 'active' && <Button variant="secondary" disabled={write.isPending} onClick={() => write.mutate(commands.syncTemplates(c.id))}>{t('whatsapp.sync')}</Button>}
                {c.status === 'active' && <Button variant="danger" disabled={write.isPending} onClick={() => write.mutate(commands.disableChannel(c.id, c.version))}>{t('whatsapp.disable')}</Button>}
              </div>
            </li>
          ))}
        </ul>
        <ErrorNote error={write.error} />
      </Card>
      <Templates />
      <DeadEvents />
      {adding && (
        <Dialog title={t('whatsapp.add')} onClose={() => setAdding(false)}>
          <ActionForm submit={t('common.save')} onCancel={() => setAdding(false)} onSubmit={async () => {
            await write.mutateAsync(commands.addChannel(form));
            setForm({ numberId: '', businessAccountId: '', accessToken: '' });
            setAdding(false);
          }}>
            <p>{t('whatsapp.addHint')}</p>
            <Field label={t('whatsapp.numberId')} dir="ltr" inputMode="numeric" pattern={DIGITS} required value={form.numberId} onChange={(e) => setForm({ ...form, numberId: e.target.value })} />
            <Field label={t('whatsapp.accountId')} dir="ltr" inputMode="numeric" pattern={DIGITS} required value={form.businessAccountId} onChange={(e) => setForm({ ...form, businessAccountId: e.target.value })} />
            <Field label={t('whatsapp.token')} hint={t('whatsapp.tokenHint')} type="password" autoComplete="off" dir="ltr" minLength={20} required value={form.accessToken} onChange={(e) => setForm({ ...form, accessToken: e.target.value })} />
          </ActionForm>
        </Dialog>
      )}
      {changing && (
        <Dialog title={t('common.edit')} onClose={() => setChanging(null)}>
          <ActionForm submit={t('common.save')} onCancel={() => setChanging(null)} onSubmit={async () => {
            const { accessToken, ...rest } = edit;
            await write.mutateAsync(commands.updateChannel(changing.id, { version: changing.version, ...rest, ...(accessToken ? { accessToken } : {}) }));
            setChanging(null);
          }}>
            <Checkbox label={t('whatsapp.bot')} checked={edit.botEnabled} onChange={(e) => setEdit({ ...edit, botEnabled: e.target.checked })} />
            <p className="hint">{t('whatsapp.botHint')}</p>
            <Field label={t('whatsapp.perMinute')} type="number" min={1} max={600} required value={edit.messagesPerMinute} onChange={(e) => setEdit({ ...edit, messagesPerMinute: Number(e.target.value) })} />
            <Field label={t('whatsapp.newToken')} hint={t('whatsapp.newTokenHint')} type="password" autoComplete="off" dir="ltr" minLength={20} value={edit.accessToken} onChange={(e) => setEdit({ ...edit, accessToken: e.target.value })} />
          </ActionForm>
        </Dialog>
      )}
    </>
  );
}

function Templates() {
  const { t } = useI18n();
  const templates = useTemplates();
  return (
    <Card title={t('whatsapp.templates')}>
      <p className="hint">{t('whatsapp.templatesHint')}</p>
      <Loaded query={templates}>
        {(rows) => (
          <DataTable caption={t('whatsapp.templates')} rows={rows} rowKey={(x) => x.id} columns={[
            { header: t('common.name'), cell: (x) => <><Ltr>{x.name}</Ltr> <span className="hint"><Ltr>{x.language}</Ltr></span></> },
            { header: t('messages.text'), cell: (x) => <span className="lines" dir="auto">{x.body}</span> },
            { header: t('common.status'), cell: (x) => <Badge tone={x.usable ? 'ok' : 'neutral'}>{x.usable ? t('whatsapp.usable') : <Ltr>{x.status}</Ltr>}</Badge> },
          ]} />
        )}
      </Loaded>
    </Card>
  );
}

function DeadEvents() {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const events = useDeadEvents();
  const write = useWrite(['whatsapp']);
  return (
    <Card title={t('whatsapp.failed')}>
      <p className="hint">{t('whatsapp.failedHint')}</p>
      <ErrorNote error={write.error} />
      <Loaded query={events}>
        {(page) => (
          <DataTable<WebhookEvent> caption={t('whatsapp.failed')} rows={page.items} rowKey={(e) => e.id} columns={[
            { header: t('common.date'), cell: (e) => formatDateTime(e.receivedAt) },
            { header: t('ai.kind'), cell: (e) => t(`eventKind.${e.kind}`) },
            { header: t('common.reason'), cell: (e) => <Ltr>{e.lastError ?? '—'}</Ltr> },
            { header: t('common.actions'), cell: (e) => <Button variant="link" disabled={write.isPending} onClick={() => write.mutate(commands.retryEvent(e.id))}>{t('whatsapp.tryAgain')}</Button> },
          ]} />
        )}
      </Loaded>
    </Card>
  );
}

export function AiSettingsPage() {
  const { t } = useI18n();
  const settings = useAiSettings();
  return (
    <>
      <PageHeader title={t('nav.settings')} />
      <SettingsTabs />
      <Loaded query={settings}>{(data) => <AiForm settings={data} />}</Loaded>
    </>
  );
}

function AiForm({ settings }: { settings: AiSettings }) {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const write = useWrite<AiSettings>(['ai']);
  const [form, setForm] = useState({ enabled: settings.enabled, dailyLimit: settings.dailyLimit });
  const [saved, setSaved] = useState(false);
  const set = (changes: Partial<typeof form>) => { setSaved(false); setForm({ ...form, ...changes }); };
  return (
    <Card title={t('settings.ai')}>
      <p>{t('ai.consent')}</p>
      <ul>
        <li>{t('ai.consentSent')}</li>
        <li>{t('ai.consentRemoved')}</li>
        <li>{t('ai.consentKept')}</li>
        <li>{t('ai.consentDecides')}</li>
      </ul>
      <ActionForm submit={t('common.save')} onSubmit={async () => { await write.mutateAsync(commands.setAi(form)); setSaved(true); }}>
        <Checkbox label={t('ai.enable')} checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <Field label={t('ai.dailyLimit')} hint={t('ai.usedToday', { n: settings.usedToday })} type="number" min={1} max={5000} required value={form.dailyLimit} onChange={(e) => set({ dailyLimit: Number(e.target.value) })} />
      </ActionForm>
      {saved && <p className="alert ok" role="status">{t('state.saved')}</p>}
      {settings.changedBy && settings.changedAt && <p className="hint">{t('ai.changedBy', { name: settings.changedBy, time: formatDateTime(settings.changedAt) })}</p>}
    </Card>
  );
}
