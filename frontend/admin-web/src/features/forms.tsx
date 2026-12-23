import type { FormField, FormTemplate } from '@core-field/shared-types';
import { FIELD_TYPES, type FieldType } from '@core-field/validation';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { commands, useForm, useForms, useWrite } from '../api/resources.js';
import { useI18n } from '../i18n/index.js';
import { ActionForm, Button, Card, Checkbox, DataTable, Field, Loaded, Ltr, PageHeader, Select, TextArea } from '../ui/index.js';
import { ConfigTabs } from './workflows.js';

export function FormList() {
  const { t } = useI18n();
  const forms = useForms();
  return (
    <>
      <PageHeader title={t('config.forms')} actions={<Link className="btn primary" to="/forms/new">{t('config.newForm')}</Link>} />
      <ConfigTabs />
      <Card>
        <Loaded query={forms}>
          {(rows) => (
            <DataTable<FormTemplate> caption={t('config.forms')} rows={rows} rowKey={(f) => f.id} columns={[
              { header: t('common.name'), cell: (f) => <Link to={`/forms/${f.id}`}><bdi>{f.name}</bdi></Link> },
              { header: t('config.fields'), cell: (f) => f.fields.length },
              { header: t('common.status'), cell: (f) => t('config.version', { n: f.version }) },
            ]} />
          )}
        </Loaded>
      </Card>
    </>
  );
}

export function FormEditor() {
  const { id = '' } = useParams();
  const form = useForm(id === 'new' ? null : id);
  if (id === 'new') return <Builder />;
  return <Loaded query={form}>{(data) => <Builder key={data.id} form={data} />}</Loaded>;
}

interface Row extends Omit<FormField, 'options'> {
  options: string;
}

const blank = (): Row => ({ key: '', type: 'text', label: '', required: false, options: '' });

function Builder({ form }: { form?: FormTemplate }) {
  const { t, label } = useI18n();
  const navigate = useNavigate();
  const write = useWrite<FormTemplate>(['forms', 'job-types']);
  const [name, setName] = useState(form?.name ?? '');
  const [fields, setFields] = useState<Row[]>(() => form?.fields.map((f) => ({ ...f, options: (f.options ?? []).join('\n') })) ?? [blank()]);
  const change = (i: number, changes: Partial<Row>) => setFields(fields.map((f, j) => (j === i ? { ...f, ...changes } : f)));
  const reorder = (i: number, by: number) => {
    const next = [...fields];
    next.splice(i + by, 0, ...next.splice(i, 1));
    setFields(next);
  };

  async function save() {
    const body = fields.map(({ options, ...field }) => ({
      ...field,
      ...(field.type === 'select' ? { options: [...new Set(options.split('\n').map((o) => o.trim()).filter(Boolean))] } : {}),
    }));
    const saved = await write.mutateAsync(form
      ? commands.newFormVersion(form.id, { baseVersion: form.version, fields: body })
      : commands.createForm({ name, fields: body }));
    void navigate(`/forms/${saved.id}`);
  }

  return (
    <>
      <PageHeader title={form ? <><bdi>{form.name}</bdi> · {t('config.version', { n: form.version })}</> : t('config.newForm')} back={['/forms', t('config.forms')]} />
      <Card>
        {form && <p className="alert info">{t('config.versionNote')}</p>}
        <ActionForm submit={t(form ? 'config.newVersion' : 'common.save')} onSubmit={save}>
          {!form && <Field label={t('common.name')} required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}
          {fields.map((field, i) => (
            <fieldset key={i}>
              <legend><bdi>{field.label || `${i + 1}`}</bdi></legend>
              <div className="pair">
                <Field label={t('config.fieldLabel')} required maxLength={120} value={field.label} onChange={(e) => change(i, { label: e.target.value })} />
                <Field label={t('config.fieldKey')} hint={<Ltr>{t('config.fieldKeyHint')}</Ltr>} dir="ltr" required pattern="[a-z][a-z0-9_]{0,39}" value={field.key} onChange={(e) => change(i, { key: e.target.value })} />
                <Select label={t('config.fieldType')} value={field.type} onChange={(e) => change(i, { type: e.target.value as FieldType })}
                  options={FIELD_TYPES.map((type) => [type, label('fieldType', type)])} />
              </div>
              {field.type === 'select' && <TextArea label={t('config.options')} required value={field.options} onChange={(e) => change(i, { options: e.target.value })} />}
              <div className="actions">
                <Checkbox label={t('config.required')} checked={field.required} onChange={(e) => change(i, { required: e.target.checked })} />
                <Button variant="link" disabled={i === 0} onClick={() => reorder(i, -1)}>{t('common.moveUp')}</Button>
                <Button variant="link" disabled={i === fields.length - 1} onClick={() => reorder(i, 1)}>{t('common.moveDown')}</Button>
                <Button variant="link" disabled={fields.length === 1} onClick={() => setFields(fields.filter((_, j) => j !== i))}>{t('common.remove')}</Button>
              </div>
            </fieldset>
          ))}
          <Button variant="secondary" onClick={() => setFields([...fields, blank()])}>{t('config.addField')}</Button>
        </ActionForm>
      </Card>
    </>
  );
}
