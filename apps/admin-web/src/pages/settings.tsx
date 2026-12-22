import type { RoleLabel, TaxRate, TenantSettings } from '@core-field/shared-types';
import { useRef, useState } from 'react';
import { api } from '../api.js';
import { ActionForm, describeError, ErrorText, Field, useLoad } from '../ui.js';

function Select<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (value: T) => void;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([option, text]) => (
          <option key={option} value={option}>{text}</option>
        ))}
      </select>
    </label>
  );
}

function CompanySettings() {
  const { data: form, setData, error } = useLoad<TenantSettings>('/api/v1/settings');
  const [saved, setSaved] = useState(false);
  if (!form) return <ErrorText error={error} />;
  const set = <K extends keyof TenantSettings>(key: K, value: TenantSettings[K]) => {
    setSaved(false);
    setData({ ...form, [key]: value });
  };
  return (
    <section>
      <h2>Company, currency and tax</h2>
      <ActionForm
        submit="Save settings"
        onSubmit={async () => {
          const { slug: _slug, ...body } = form;
          setData(await api<TenantSettings>('PATCH', '/api/v1/settings', { body }));
          setSaved(true);
        }}
      >
        <Field label="Company name" value={form.name} onChange={(e) => set('name', e.target.value)} required />
        <Field label="Currency" value={form.currency} onChange={(e) => set('currency', e.target.value.toUpperCase())} maxLength={3} required />
        <Field label="Decimal places" type="number" min={0} max={3} value={form.currencyDecimals} onChange={(e) => set('currencyDecimals', Number(e.target.value))} />
        <Select label="Currency shown as" value={form.currencyDisplay} options={[['code', 'Code'], ['symbol', 'Symbol']]} onChange={(v) => set('currencyDisplay', v)} />
        <label className="check">
          <input type="checkbox" checked={form.priceIncludesTax} onChange={(e) => set('priceIncludesTax', e.target.checked)} />
          Prices include tax
        </label>
        <Select label="Rounding" value={form.roundingMode} options={[['half_up', 'Half up'], ['half_even', 'Half even']]} onChange={(v) => set('roundingMode', v)} />
        <Select label="Round per" value={form.roundingLevel} options={[['line', 'Line'], ['document', 'Document']]} onChange={(v) => set('roundingLevel', v)} />
        <Field label="Cash rounding increment" value={form.cashIncrement} onChange={(e) => set('cashIncrement', e.target.value)} inputMode="decimal" />
        <Field label="Time zone" value={form.timezone} onChange={(e) => set('timezone', e.target.value)} required />
        <Field label="Locale" value={form.locale} onChange={(e) => set('locale', e.target.value)} required />
      </ActionForm>
      {saved && <p role="status">Saved.</p>}
    </section>
  );
}

function TaxRates() {
  const rates = useLoad<TaxRate[]>('/api/v1/tax-rates');
  const [form, setForm] = useState({ name: '', ratePercent: '', isDefault: false });
  const key = useRef(crypto.randomUUID());
  const change = (next: typeof form) => {
    key.current = crypto.randomUUID();
    setForm(next);
  };
  async function patch(id: string, body: Partial<TaxRate>) {
    try {
      await api('PATCH', `/api/v1/tax-rates/${id}`, { body });
      await rates.reload();
    } catch (failure) {
      rates.setError(describeError(failure));
    }
  }
  return (
    <section>
      <h2>Tax rates</h2>
      <ErrorText error={rates.error} />
      <table>
        <thead>
          <tr><th>Name</th><th>Rate %</th><th>Status</th><th>Actions</th></tr>
        </thead>
        <tbody>
          {rates.data?.map((rate) => (
            <tr key={rate.id}>
              <td>{rate.name}</td>
              <td>{rate.ratePercent}</td>
              <td>{!rate.active ? 'Inactive' : rate.isDefault ? 'Default' : 'Active'}</td>
              <td>
                {rate.active && !rate.isDefault && (
                  <button className="secondary" onClick={() => void patch(rate.id, { isDefault: true })}>Make default</button>
                )}
                <button className="secondary" onClick={() => void patch(rate.id, { active: !rate.active })}>
                  {rate.active ? 'Deactivate' : 'Activate'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ActionForm
        submit="Add tax rate"
        onSubmit={async () => {
          await api('POST', '/api/v1/tax-rates', { body: form, idempotencyKey: key.current });
          change({ name: '', ratePercent: '', isDefault: false });
          await rates.reload();
        }}
      >
        <Field label="Tax name" value={form.name} onChange={(e) => change({ ...form, name: e.target.value })} required />
        <Field label="Rate percent" value={form.ratePercent} inputMode="decimal" pattern="\d{1,3}(\.\d{1,4})?" onChange={(e) => change({ ...form, ratePercent: e.target.value })} required />
        <label className="check">
          <input type="checkbox" checked={form.isDefault} onChange={(e) => change({ ...form, isDefault: e.target.checked })} />
          Default rate
        </label>
      </ActionForm>
    </section>
  );
}

export function Settings() {
  return (
    <>
      <h1>Settings</h1>
      <CompanySettings />
      <TaxRates />
    </>
  );
}

export function RoleLabels({ onChanged }: { onChanged: () => Promise<void> }) {
  const { data, setData, error, setError } = useLoad<RoleLabel[]>('/api/v1/role-labels');
  async function save(role: RoleLabel['role'], label: string | null) {
    try {
      setData(await api<RoleLabel[]>('PUT', '/api/v1/role-labels', { body: { role, label } }));
      setError(null);
      await onChanged();
    } catch (failure) {
      setError(describeError(failure));
    }
  }
  return (
    <>
      <h1>Role labels</h1>
      <p className="hint">Labels change what people see. Permissions stay the same.</p>
      <ErrorText error={error} />
      {data?.map((entry) => (
        <form
          key={`${entry.role}:${entry.label}`}
          className="inline"
          onSubmit={(event) => {
            event.preventDefault();
            void save(entry.role, new FormData(event.currentTarget).get('label') as string);
          }}
        >
          <label className="field">
            <span>{entry.role}</span>
            <input name="label" defaultValue={entry.label} maxLength={60} required />
          </label>
          <button type="submit">Save</button>
          {!entry.isDefault && (
            <button type="button" className="secondary" onClick={() => void save(entry.role, null)}>Use default</button>
          )}
        </form>
      ))}
    </>
  );
}
