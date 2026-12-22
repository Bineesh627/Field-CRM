import type { JobType, Workflow } from '@core-field/shared-types';
import {
  REQUIRED_FIELDS, STATUS_CATEGORIES, type StatusCategory, TRANSITION_PERMISSIONS,
} from '@core-field/validation';
import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  commands, useForms, useIndustryTemplates, useJobTypes, useWorkflows, useWrite,
} from '../api/resources.js';
import { useI18n } from '../i18n/index.js';
import {
  ActionForm, Badge, Button, Card, Checkbox, DataTable, Dialog, ErrorNote, Field, Loaded, PageHeader, Select, Tabs,
} from '../ui/index.js';

export function ConfigTabs() {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const tab = (to: string, key: 'config.workflows' | 'config.jobTypes' | 'config.forms') =>
    ({ to, label: t(key), current: pathname === to || pathname.startsWith(`${to}/`) });
  return <Tabs label={t('nav.workflows')} tabs={[tab('/workflows', 'config.workflows'), tab('/job-types', 'config.jobTypes'), tab('/forms', 'config.forms')]} />;
}

export function WorkflowList() {
  const { t } = useI18n();
  const workflows = useWorkflows();
  const templates = useIndustryTemplates();
  const write = useWrite(['workflows', 'job-types', 'forms']);
  return (
    <>
      <PageHeader title={t('nav.workflows')} actions={<Link className="btn primary" to="/workflows/new">{t('config.newWorkflow')}</Link>} />
      <ConfigTabs />
      <Card>
        <Loaded query={workflows}>
          {(rows) => (
            <DataTable<Workflow> caption={t('config.workflows')} rows={rows} rowKey={(w) => w.id} columns={[
              { header: t('common.name'), cell: (w) => <Link to={`/workflows/${w.id}`}><bdi>{w.name}</bdi></Link> },
              { header: t('config.statuses'), cell: (w) => w.statuses.filter((s) => s.active).map((s) => <span key={s.id}><Badge tone={s.category}><bdi>{s.label}</bdi></Badge> </span>) },
            ]} />
          )}
        </Loaded>
        <div className="form-actions">
          {templates.data?.map((template) => (
            <Button key={template.key} variant="secondary" disabled={write.isPending} onClick={() => write.mutate(commands.applyTemplate(template.key))}>
              {t('config.applyTemplate', { name: template.name })}
            </Button>
          ))}
        </div>
        <ErrorNote error={write.error} />
      </Card>
    </>
  );
}

export function WorkflowEditor() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const workflows = useWorkflows();
  if (id === 'new') return <WorkflowForm />;
  return (
    <Loaded query={workflows}>
      {(rows) => {
        const workflow = rows.find((w) => w.id === id);
        return workflow ? <WorkflowForm key={workflow.version} workflow={workflow} /> : <PageHeader title={t('state.notFound')} />;
      }}
    </Loaded>
  );
}

interface StatusRow {
  ref: string;
  id?: string;
  label: string;
  category: StatusCategory;
  active: boolean;
}

interface MoveRow {
  from: string;
  to: string;
  permission: string;
  requiresReason: boolean;
  requiredFields: string[];
}

function WorkflowForm({ workflow }: { workflow?: Workflow }) {
  const { t, label } = useI18n();
  const navigate = useNavigate();
  const write = useWrite<Workflow>(['workflows']);
  const [name, setName] = useState(workflow?.name ?? '');
  const [saved, setSaved] = useState(false);
  const [statuses, setStatuses] = useState<StatusRow[]>(() =>
    workflow?.statuses.map((s) => ({ ref: s.id, id: s.id, label: s.label, category: s.category, active: s.active }))
    ?? (['pending', 'in_progress', 'done', 'cancelled'] as const).map((category) => ({
      ref: crypto.randomUUID(), label: '', category, active: true,
    })));
  const [moves, setMoves] = useState<MoveRow[]>(() =>
    workflow?.transitions.map((m) => ({
      from: m.fromStatusId, to: m.toStatusId, permission: m.permission, requiresReason: m.requiresReason, requiredFields: m.requiredFields,
    })) ?? []);
  const changeStatus = (i: number, changes: Partial<StatusRow>) => setStatuses(statuses.map((s, j) => (j === i ? { ...s, ...changes } : s)));
  const changeMove = (i: number, changes: Partial<MoveRow>) => setMoves(moves.map((m, j) => (j === i ? { ...m, ...changes } : m)));
  const reorder = (i: number, by: number) => {
    const next = [...statuses];
    next.splice(i + by, 0, ...next.splice(i, 1));
    setStatuses(next);
  };
  const choices = statuses.filter((s) => s.active).map((s) => [s.ref, s.label || label('category', s.category)] as const);

  async function save() {
    setSaved(false);
    const live = new Set(statuses.filter((s) => s.active).map((s) => s.ref));
    const body = {
      name,
      statuses,
      // A retired status takes its moves with it.
      ...(workflow || moves.length ? { transitions: moves.filter((m) => live.has(m.from) && live.has(m.to)) } : {}),
    };
    const result = await write.mutateAsync(workflow
      ? commands.updateWorkflow(workflow.id, { ...body, version: workflow.version })
      : commands.createWorkflow(body));
    setSaved(true);
    if (!workflow) void navigate(`/workflows/${result.id}`);
  }

  return (
    <>
      <PageHeader title={workflow ? <bdi>{workflow.name}</bdi> : t('config.newWorkflow')} back={['/workflows', t('config.workflows')]} />
      <Card>
        {saved && <p className="alert ok" role="status">{t('state.saved')}</p>}
        <ActionForm submit={t('common.save')} onSubmit={save}>
          <Field label={t('common.name')} required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          <h2>{t('config.statuses')}</h2>
          {statuses.map((status, i) => (
            <fieldset key={status.ref}>
              <legend><bdi>{status.label || `${i + 1}`}</bdi></legend>
              <div className="pair">
                <Field label={t('config.statusLabel')} required maxLength={60} value={status.label} onChange={(e) => changeStatus(i, { label: e.target.value })} />
                <Select label={t('job.stage')} value={status.category} disabled={Boolean(status.id)} onChange={(e) => changeStatus(i, { category: e.target.value as StatusCategory })}
                  options={STATUS_CATEGORIES.map((c) => [c, label('category', c)])} />
              </div>
              <div className="actions">
                <Checkbox label={t('common.active')} checked={status.active} onChange={(e) => changeStatus(i, { active: e.target.checked })} />
                <Button variant="link" disabled={i === 0} onClick={() => reorder(i, -1)}>{t('common.moveUp')}</Button>
                <Button variant="link" disabled={i === statuses.length - 1} onClick={() => reorder(i, 1)}>{t('common.moveDown')}</Button>
                {!status.id && <Button variant="link" onClick={() => setStatuses(statuses.filter((_, j) => j !== i))}>{t('common.remove')}</Button>}
              </div>
            </fieldset>
          ))}
          <Button variant="secondary" onClick={() => setStatuses([...statuses, { ref: crypto.randomUUID(), label: '', category: 'pending', active: true }])}>{t('config.addStatus')}</Button>

          <h2>{t('config.moves')}</h2>
          {!workflow && <p className="hint">{t('config.defaultMoves')}</p>}
          {moves.map((move, i) => (
            <fieldset key={i}>
              <legend>{i + 1}</legend>
              <div className="pair">
                <Select label={t('config.from')} required value={move.from} placeholder={t('common.none')} options={choices} onChange={(e) => changeMove(i, { from: e.target.value })} />
                <Select label={t('config.to')} required value={move.to} placeholder={t('common.none')} options={choices} onChange={(e) => changeMove(i, { to: e.target.value })} />
                <Select label={t('config.who')} value={move.permission} onChange={(e) => changeMove(i, { permission: e.target.value })}
                  options={TRANSITION_PERMISSIONS.map((p) => [p, label('permission', p)])} />
              </div>
              <div className="actions">
                <Checkbox label={t('config.needsReason')} checked={move.requiresReason} onChange={(e) => changeMove(i, { requiresReason: e.target.checked })} />
                {REQUIRED_FIELDS.map((field) => (
                  <Checkbox key={field} label={`${t('config.requires')}: ${label('requirement', field)}`} checked={move.requiredFields.includes(field)}
                    onChange={(e) => changeMove(i, { requiredFields: e.target.checked ? [...move.requiredFields, field] : move.requiredFields.filter((f) => f !== field) })} />
                ))}
                <Button variant="link" onClick={() => setMoves(moves.filter((_, j) => j !== i))}>{t('common.remove')}</Button>
              </div>
            </fieldset>
          ))}
          <Button variant="secondary" onClick={() => setMoves([...moves, { from: '', to: '', permission: 'job.transition', requiresReason: false, requiredFields: [] }])}>{t('config.addMove')}</Button>
        </ActionForm>
      </Card>
    </>
  );
}

export function JobTypeList() {
  const { t } = useI18n();
  const types = useJobTypes();
  const workflows = useWorkflows();
  const forms = useForms();
  const [editing, setEditing] = useState<JobType | 'new' | null>(null);
  return (
    <>
      <PageHeader title={t('config.jobTypes')} actions={<Button onClick={() => setEditing('new')}>{t('config.newJobType')}</Button>} />
      <ConfigTabs />
      <Card>
        <Loaded query={types}>
          {(rows) => (
            <DataTable<JobType> caption={t('config.jobTypes')} rows={rows} rowKey={(x) => x.id} columns={[
              { header: t('common.name'), cell: (x) => <Button variant="link" onClick={() => setEditing(x)}><bdi>{x.name}</bdi></Button> },
              { header: t('config.workflow'), cell: (x) => <bdi>{workflows.data?.find((w) => w.id === x.workflowId)?.name ?? '—'}</bdi> },
              { header: t('config.form'), cell: (x) => <bdi>{forms.data?.find((f) => f.id === x.formTemplateId)?.name ?? '—'}</bdi> },
              { header: t('config.minutes'), cell: (x) => x.defaultMinutes },
              { header: t('common.status'), cell: (x) => <Badge tone={x.active ? 'ok' : 'neutral'}>{t(x.active ? 'common.active' : 'common.inactive')}</Badge> },
            ]} />
          )}
        </Loaded>
      </Card>
      {editing && <JobTypeDialog jobType={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function JobTypeDialog({ jobType, onClose }: { jobType?: JobType; onClose: () => void }) {
  const { t } = useI18n();
  const workflows = useWorkflows();
  const forms = useForms();
  const write = useWrite(['job-types']);
  const [form, setForm] = useState({
    name: jobType?.name ?? '', workflowId: jobType?.workflowId ?? '', formTemplateId: jobType?.formTemplateId ?? '',
    defaultMinutes: String(jobType?.defaultMinutes ?? 60), active: jobType?.active ?? true,
  });
  const set = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });
  return (
    <Dialog title={t(jobType ? 'common.edit' : 'config.newJobType')} onClose={onClose}>
      <ActionForm submit={t('common.save')} onCancel={onClose} onSubmit={async () => {
        const shared = { name: form.name, defaultMinutes: Number(form.defaultMinutes) };
        await write.mutateAsync(jobType
          ? commands.updateJobType(jobType.id, { ...shared, version: jobType.version, active: form.active, formTemplateId: form.formTemplateId || null })
          : commands.createJobType({ ...shared, workflowId: form.workflowId, ...(form.formTemplateId ? { formTemplateId: form.formTemplateId } : {}) }));
        onClose();
      }}>
        <Field label={t('common.name')} required maxLength={120} value={form.name} onChange={(e) => set({ name: e.target.value })} />
        <Select label={t('config.workflow')} required disabled={Boolean(jobType)} value={form.workflowId} placeholder={t('common.none')} onChange={(e) => set({ workflowId: e.target.value })}
          options={(workflows.data ?? []).map((w) => [w.id, w.name])} />
        <Select label={t('config.form')} value={form.formTemplateId} placeholder={t('common.none')} onChange={(e) => set({ formTemplateId: e.target.value })}
          options={(forms.data ?? []).map((f) => [f.id, f.name])} />
        <Field label={t('config.minutes')} type="number" required min={1} max={10080} value={form.defaultMinutes} onChange={(e) => set({ defaultMinutes: e.target.value })} />
        {jobType && <Checkbox label={t('common.active')} checked={form.active} onChange={(e) => set({ active: e.target.checked })} />}
      </ActionForm>
    </Dialog>
  );
}
