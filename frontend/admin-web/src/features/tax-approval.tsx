/** The lock on invoices with tax: whether it is open, and recording an accountant's approval. */
import type { TaxApproval } from '@core-field/shared-types';
import { COUNTRY_CODES } from '@core-field/validation';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { commands, useTaxApproval, useTaxRates, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { ActionForm, Badge, Button, Card, Checkbox, Dialog, Field, Loaded, Select, TextArea } from '../ui/index.js';

function useCountries() {
  const { language } = useI18n();
  return useMemo(() => {
    const names = new Intl.DisplayNames(language, { type: 'region' });
    return COUNTRY_CODES.map((code) => [code, names.of(code) ?? code] as [string, string]).sort((a, b) => a[1].localeCompare(b[1], language));
  }, [language]);
}

export function TaxApprovalCard() {
  const approval = useTaxApproval();
  return <Loaded query={approval}>{(data) => <View approval={data} />}</Loaded>;
}

function View({ approval: { state, approval, configurationId } }: { approval: TaxApproval }) {
  const { t } = useI18n();
  const { formatDay, formatDateTime } = useSession();
  const countries = useCountries();
  const rates = useTaxRates();
  const write = useWrite<TaxApproval>(['tax-approval', 'tax-rates']);
  const [open, setOpen] = useState<'approve' | 'withdraw' | null>(null);
  const [form, setForm] = useState({ accountantName: '', country: '', approvedOn: '', note: '', sure: false });
  const set = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });
  const active = (rates.data ?? []).filter((r) => r.active);
  const close = () => { setOpen(null); setForm({ accountantName: '', country: '', approvedOn: '', note: '', sure: false }); };
  return (
    <Card title={t('taxLock.title')} actions={<Badge tone={state === 'open' ? 'ok' : 'danger'}>{t(state === 'open' ? 'taxLock.open' : 'taxLock.locked')}</Badge>}>
      <p>{t(`taxLock.state.${state}`)}</p>
      {approval && (
        <dl className="facts">
          <dt>{t('taxLock.accountant')}</dt><dd><bdi>{approval.accountantName}</bdi></dd>
          <dt>{t('taxLock.country')}</dt><dd>{countries.find(([code]) => code === approval.country)?.[1] ?? approval.country}</dd>
          <dt>{t('taxLock.approvedOn')}</dt><dd>{formatDay(approval.approvedOn)}</dd>
          <dt>{t('taxLock.recorded')}</dt><dd><bdi>{approval.recordedBy}</bdi>, {formatDateTime(approval.recordedAt)}</dd>
          {approval.note && <><dt>{t('common.notes')}</dt><dd dir="auto">{approval.note}</dd></>}
        </dl>
      )}
      <p className="hint">{t('taxLock.notChecked')}</p>
      <div className="form-actions">
        {state !== 'open' && <Button disabled={!active.length} onClick={() => setOpen('approve')}>{t('taxLock.record')}</Button>}
        {(state === 'open' || state === 'changed') && <Button variant="secondary" onClick={() => setOpen('withdraw')}>{t('taxLock.withdraw')}</Button>}
      </div>
      {state !== 'open' && rates.data && !active.length && <p className="hint">{t('taxLock.noRates')}</p>}
      {open === 'approve' && (
        <Dialog title={t('taxLock.record')} onClose={close}>
          <ActionForm submit={t('taxLock.save')} onCancel={close} onSubmit={async () => {
            const { sure: _, note, ...body } = form;
            await write.mutateAsync(commands.approveTax({ ...body, ...(note.trim() ? { note: note.trim() } : {}), configurationId }));
            close();
          }}>
            <p>{t('taxLock.covers')}</p>
            <ul>
              {active.map((r) => (
                <li key={r.id}><bdi>{r.name}</bdi> <bdi dir="ltr">{Number(r.ratePercent)}%</bdi>
                  {r.components.length > 0 && <> ({r.components.map((c) => `${c.name} ${Number(c.ratePercent)}%`).join(', ')})</>}</li>
              ))}
            </ul>
            <Field label={t('taxLock.accountant')} required maxLength={200} value={form.accountantName} onChange={(e) => set({ accountantName: e.target.value })} />
            <div className="pair">
              <Select label={t('taxLock.country')} required value={form.country} placeholder={t('taxLock.chooseCountry')} options={countries} onChange={(e) => set({ country: e.target.value })} />
              <Field label={t('taxLock.approvedOn')} type="date" required value={form.approvedOn} onChange={(e) => set({ approvedOn: e.target.value })} />
            </div>
            <TextArea label={t('common.notes')} hint={t('taxLock.noteHint')} maxLength={1000} value={form.note} onChange={(e) => set({ note: e.target.value })} />
            <Checkbox label={t('taxLock.sure')} required checked={form.sure} onChange={(e) => set({ sure: e.target.checked })} />
          </ActionForm>
        </Dialog>
      )}
      {open === 'withdraw' && (
        <Dialog title={t('taxLock.withdraw')} onClose={close}>
          <ActionForm submit={t('taxLock.withdraw')} onCancel={close} onSubmit={async () => {
            await write.mutateAsync(commands.withdrawTaxApproval(form.note.trim() ? { note: form.note.trim() } : {}));
            close();
          }}>
            <p>{t('taxLock.withdrawHint')}</p>
            <TextArea label={t('common.reason')} maxLength={1000} value={form.note} onChange={(e) => set({ note: e.target.value })} />
          </ActionForm>
        </Dialog>
      )}
    </Card>
  );
}

/** On a draft with tax: says beforehand why it cannot be issued, and where that is changed. */
export function TaxLockNotice() {
  const { t } = useI18n();
  const { can } = useSession();
  const approval = useTaxApproval();
  if (!approval.data || approval.data.state === 'open') return null;
  return (
    <p className="alert error" role="status">
      {t('taxLock.draft')} {can('settings.manage') ? <Link to="/settings/tax">{t('taxLock.goThere')}</Link> : t('taxLock.askAdmin')}
    </p>
  );
}
