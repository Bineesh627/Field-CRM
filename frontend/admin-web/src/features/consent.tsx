/** Whether somebody agreed to WhatsApp messages, for what, and how that is known. The server decides what may be sent. */
import type { ConsentEntry, ConsentState } from '@core-field/shared-types';
import { CONSENT_PURPOSES, type ConsentPurpose, consentWording, OFFICE_CONSENT_SOURCES } from '@core-field/validation';
import { useState } from 'react';
import { commands, type Recipient, useConsents, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { dayOf, instant, timeOf } from '../lib/time.js';
import { ActionForm, Badge, Button, Card, Dialog, Empty, Field, Loaded, Ltr, Select, TextArea } from '../ui/index.js';

const TONES: Record<ConsentState, string> = { granted: 'ok', missing: 'neutral', withdrawn: 'danger', invalid: 'high' };
const FEW = 5;

export function ConsentCard({ who }: { who: Recipient }) {
  const { t } = useI18n();
  const { can } = useSession();
  const [all, setAll] = useState(false);
  const [recording, setRecording] = useState<'granted' | 'withdrawn' | null>(null);
  const consents = useConsents(who, all ? 100 : FEW);
  return (
    <Card title={t('consent.title')}>
      <Loaded query={consents}>
        {(c) => (
          <>
            <dl className="facts">
              {CONSENT_PURPOSES.map((purpose) => (
                <div key={purpose} style={{ display: 'contents' }}>
                  <dt>{t(`consentPurpose.${purpose}`)}</dt>
                  <dd><Badge tone={TONES[c[purpose]]}>{t(`consentState.${c[purpose]}`)}</Badge></dd>
                </div>
              ))}
            </dl>
            {can('message.send') && (
              <div className="form-actions">
                <Button variant="secondary" onClick={() => setRecording('granted')}>{t('consent.record')}</Button>
                <Button variant="secondary" onClick={() => setRecording('withdrawn')}>{t('consent.withdraw')}</Button>
              </div>
            )}
            <h3>{t('consent.history')}</h3>
            {c.items.length ? <ul className="plain" aria-label={t('consent.history')}>{c.items.map((entry) => <Entry key={entry.id} entry={entry} />)}</ul> : <Empty />}
            {c.nextCursor && !all && <Button variant="link" onClick={() => setAll(true)}>{t('consent.more')}</Button>}
            {c.nextCursor && all && <p className="alert info">{t('consent.truncated')}</p>}
          </>
        )}
      </Loaded>
      {recording && <RecordConsent who={who} status={recording} onClose={() => setRecording(null)} />}
    </Card>
  );
}

function Entry({ entry }: { entry: ConsentEntry }) {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  return (
    <li>
      <div><Badge tone={TONES[entry.status]}>{t(`consentState.${entry.status}`)}</Badge> {t(`consentPurpose.${entry.purpose}`)}</div>
      <div className="hint">
        {formatDateTime(entry.obtainedAt)} · {t(`consentSource.${entry.source}`)}
        {entry.phone && <> · <Ltr>+{entry.phone}</Ltr></>}
        {entry.recordedBy && <> · {t('consent.recordedBy')} <bdi>{entry.recordedBy}</bdi>, {formatDateTime(entry.recordedAt)}</>}
      </div>
      {entry.wording && <div className="hint lines" dir="auto">{entry.wording}</div>}
      {entry.note && <div className="hint lines" dir="auto">{entry.note}</div>}
    </li>
  );
}

function RecordConsent({ who, status, onClose }: { who: Recipient; status: 'granted' | 'withdrawn'; onClose: () => void }) {
  const { t, language } = useI18n();
  const { me, zone } = useSession();
  const write = useWrite(['messages']);
  const usual = (purpose: ConsentPurpose) => consentWording(purpose, language, me.tenant.name);
  const [now] = useState(() => { const date = new Date(); return `${dayOf(date, zone)}T${timeOf(date, zone)}`; });
  const [form, setForm] = useState({ purpose: 'service' as ConsentPurpose, source: '', when: now, wording: usual('service'), note: '' });
  const granted = status === 'granted';

  async function save() {
    const { purpose, source, when, wording, note } = form;
    await write.mutateAsync(commands.recordConsent({
      ...who, purpose, status, source,
      // The field has no seconds, and a withdrawal a moment ago would count as later.
      obtainedAt: when === now ? new Date().toISOString() : instant(when.slice(0, 10), when.slice(11, 16), zone),
      ...(granted ? { wording: wording.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}),
    }));
    onClose();
  }

  return (
    <Dialog title={t(granted ? 'consent.record' : 'consent.withdraw')} onClose={onClose}>
      <ActionForm submit={t('common.save')} onCancel={onClose} onSubmit={save}>
        <p>{t(granted ? 'consent.recordHint' : 'consent.withdrawHint')}</p>
        <Select label={t('consent.purpose')} required value={form.purpose} options={CONSENT_PURPOSES.map((p) => [p, t(`consentPurpose.${p}`)])}
          onChange={(e) => {
            const purpose = e.target.value as ConsentPurpose;
            setForm({ ...form, purpose, wording: form.wording === usual(form.purpose) ? usual(purpose) : form.wording });
          }} />
        <Select label={t('consent.source')} required value={form.source} placeholder={t('consent.chooseSource')}
          onChange={(e) => setForm({ ...form, source: e.target.value })} options={OFFICE_CONSENT_SOURCES.map((s) => [s, t(`consentSource.${s}`)])} />
        <Field label={t('consent.when')} type="datetime-local" required max={now} value={form.when} hint={t('dispatch.timezone', { zone })}
          onChange={(e) => setForm({ ...form, when: e.target.value })} />
        {granted && <TextArea label={t('consent.wording')} required maxLength={1000} hint={t('consent.wordingHint')} value={form.wording} onChange={(e) => setForm({ ...form, wording: e.target.value })} />}
        <TextArea label={t('common.notes')} maxLength={1000} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
      </ActionForm>
    </Dialog>
  );
}
