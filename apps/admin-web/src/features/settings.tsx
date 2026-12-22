import type { TaxRate, TenantSettings } from '@core-field/shared-types';
import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { commands, useSettings, useTaxRates, useWrite } from '../api/resources.js';
import { useAuth } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import {
  ActionForm, Badge, Button, Card, Checkbox, DataTable, ErrorNote, Field, Loaded, Ltr, PageHeader, Select, Tabs,
} from '../ui/index.js';

type Section = 'company' | 'tax' | 'localization';

export function Settings({ section }: { section: Section }) {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const settings = useSettings();
  const tab = (to: string, key: `settings.${Section}`) => ({ to, label: t(key), current: pathname === to });
  return (
    <>
      <PageHeader title={t('nav.settings')} />
      <Tabs label={t('nav.settings')} tabs={[
        tab('/settings', 'settings.company'), tab('/settings/tax', 'settings.tax'), tab('/settings/localization', 'settings.localization'),
      ]} />
      <Loaded query={settings}>{(data) => <SettingsForm key={section} section={section} settings={data} />}</Loaded>
      {section === 'tax' && <TaxRates />}
    </>
  );
}

const KEYS: Record<Section, Array<keyof TenantSettings>> = {
  company: ['name'],
  tax: ['currency', 'currencyDecimals', 'currencyDisplay', 'priceIncludesTax', 'roundingMode', 'roundingLevel', 'cashIncrement'],
  localization: ['timezone', 'locale'],
};

function SettingsForm({ section, settings }: { section: Section; settings: TenantSettings }) {
  const { t } = useI18n();
  const { reload } = useAuth();
  const write = useWrite<TenantSettings>(['settings', 'jobs']);
  const [form, setForm] = useState(settings);
  const [saved, setSaved] = useState(false);
  const set = <K extends keyof TenantSettings>(key: K, value: TenantSettings[K]) => {
    setSaved(false);
    setForm({ ...form, [key]: value });
  };
  async function save() {
    // Only this page's fields, so it never overwrites a change made on another.
    await write.mutateAsync(commands.updateSettings(Object.fromEntries(KEYS[section].map((k) => [k, form[k]]))));
    await reload();
    setSaved(true);
  }
  return (
    <Card>
      <ActionForm submit={t('common.save')} onSubmit={save}>
        {section === 'company' && (
          <>
            <Field label={t('signup.company')} required maxLength={200} value={form.name} onChange={(e) => set('name', e.target.value)} />
            <p className="hint">{t('signup.slug')}: <Ltr>{form.slug}</Ltr></p>
          </>
        )}
        {section === 'tax' && (
          <>
            <div className="pair">
              <Select label={t('settings.currency')} value={form.currency} onChange={(e) => set('currency', e.target.value)}
                options={Intl.supportedValuesOf('currency').map((c) => [c, c])} />
              <Field label={t('settings.decimals')} type="number" min={0} max={3} required value={form.currencyDecimals} onChange={(e) => set('currencyDecimals', Number(e.target.value))} />
              <Select label={t('settings.currencyShown')} value={form.currencyDisplay} onChange={(e) => set('currencyDisplay', e.target.value as 'code')}
                options={[['code', t('settings.code')], ['symbol', t('settings.symbol')]]} />
              <Select label={t('settings.rounding')} value={form.roundingMode} onChange={(e) => set('roundingMode', e.target.value as 'half_up')}
                options={[['half_up', t('settings.halfUp')], ['half_even', t('settings.halfEven')]]} />
              <Select label={t('settings.roundPer')} value={form.roundingLevel} onChange={(e) => set('roundingLevel', e.target.value as 'line')}
                options={[['line', t('settings.line')], ['document', t('settings.document')]]} />
              <Field label={t('settings.cash')} dir="ltr" inputMode="decimal" pattern="\d{1,11}(\.\d{1,3})?" required value={form.cashIncrement} onChange={(e) => set('cashIncrement', e.target.value)} />
            </div>
            <Checkbox label={t('settings.includesTax')} checked={form.priceIncludesTax} onChange={(e) => set('priceIncludesTax', e.target.checked)} />
          </>
        )}
        {section === 'localization' && (
          <>
            <Select label={t('settings.timezone')} value={form.timezone} onChange={(e) => set('timezone', e.target.value)}
              options={[...new Set([form.timezone, ...Intl.supportedValuesOf('timeZone')])].map((z) => [z, z])} />
            <Field label={t('settings.locale')} dir="ltr" required pattern="[a-z]{2}(-[A-Z]{2})?" value={form.locale} onChange={(e) => set('locale', e.target.value)} />
            <p className="hint">{t('settings.preview')}: <Preview timezone={form.timezone} locale={form.locale} /></p>
          </>
        )}
      </ActionForm>
      {saved && <p className="alert ok" role="status">{t('state.saved')}</p>}
    </Card>
  );
}

function Preview({ timezone, locale }: { timezone: string; locale: string }) {
  let text = '—';
  try {
    text = new Intl.DateTimeFormat(locale, { timeZone: timezone, dateStyle: 'full', timeStyle: 'short' }).format(new Date());
  } catch {
    // Half-typed locale.
  }
  return <bdi>{text}</bdi>;
}

function TaxRates() {
  const { t } = useI18n();
  const rates = useTaxRates();
  const write = useWrite(['tax-rates']);
  const [form, setForm] = useState({ name: '', ratePercent: '', isDefault: false });
  return (
    <Card title={t('settings.taxRates')}>
      <ErrorNote error={write.error} />
      <Loaded query={rates}>
        {(rows) => (
          <DataTable<TaxRate> caption={t('settings.taxRates')} rows={rows} rowKey={(r) => r.id} columns={[
            { header: t('settings.taxName'), cell: (r) => <bdi>{r.name}</bdi> },
            { header: t('settings.rate'), cell: (r) => <Ltr>{r.ratePercent}</Ltr> },
            { header: t('common.status'), cell: (r) => <Badge tone={r.active ? 'ok' : 'neutral'}>{t(!r.active ? 'common.inactive' : r.isDefault ? 'settings.default' : 'common.active')}</Badge> },
            {
              header: t('common.actions'),
              cell: (r) => (
                <div className="actions">
                  {r.active && !r.isDefault && <Button variant="link" onClick={() => write.mutate(commands.updateTaxRate(r.id, { isDefault: true }))}>{t('settings.makeDefault')}</Button>}
                  <Button variant="link" onClick={() => write.mutate(commands.updateTaxRate(r.id, { active: !r.active }))}>{t(r.active ? 'staff.deactivate' : 'staff.activate')}</Button>
                </div>
              ),
            },
          ]} />
        )}
      </Loaded>
      <h3>{t('settings.addRate')}</h3>
      <ActionForm submit={t('settings.addRate')} onSubmit={async () => {
        await write.mutateAsync(commands.createTaxRate(form));
        setForm({ name: '', ratePercent: '', isDefault: false });
      }}>
        <div className="pair">
          <Field label={t('settings.taxName')} required maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <Field label={t('settings.rate')} dir="ltr" inputMode="decimal" pattern="\d{1,3}(\.\d{1,4})?" required value={form.ratePercent} onChange={(e) => setForm({ ...form, ratePercent: e.target.value })} />
        </div>
        <Checkbox label={t('settings.default')} checked={form.isDefault} onChange={(e) => setForm({ ...form, isDefault: e.target.checked })} />
      </ActionForm>
    </Card>
  );
}
