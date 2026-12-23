import type { FormResponse, Job, Workflow, WorkflowTransition } from '@core-field/shared-types';
import { EXCEPTIONS } from '@core-field/validation';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  commands, downloadAttachment, useAsset, useAttachments, useExtraWork, useFormResponse, useJob, useJobEvents,
  useJobFeedback,
  useJobTypes, useReadings, useSurvey, useWorkflows, useWrite,
} from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import {
  ActionForm, Badge, Button, Card, Checkbox, Dialog, Empty, ErrorNote, Field, Loaded, Ltr, PageHeader, Select, TextArea,
} from '../ui/index.js';
import { SuggestionsCard } from './ai.js';
import { MoneyCard } from './quotations.js';
import { JobSlaCard } from './sla.js';
import { AssignDialog, isOpen, JobDialog, saveFile, StatusBadge, usePeople } from './shared.js';
import { JobStockCard } from './stock.js';

export function JobDetail() {
  const { id = '' } = useParams();
  const job = useJob(id);
  const { t } = useI18n();
  return (
    <Loaded query={job}>
      {(data) => (
        <>
          <PageHeader title={t('job.numbered', { n: data.number })} back={['/jobs', t('nav.jobs')]} />
          <JobView job={data} />
        </>
      )}
    </Loaded>
  );
}

function JobView({ job }: { job: Job }) {
  const { can } = useSession();
  return (
    <div className="columns">
      <div>
        <Summary job={job} />
        {can('execution.view') && <><Execution job={job} /><SiteRecords job={job} /></>}
        {can('extra_work.view') && <ExtraWorkCard job={job} />}
        {can('execution.view') && <FeedbackCard job={job} />}
        {can('inventory.view') && <JobStockCard jobId={job.id} open={isOpen(job)} />}
        <MoneyCard customer={[job.customerId, job.customerName ?? '']} jobId={job.id} />
        <SuggestionsCard targetId={job.id} kinds={['job_summary']} />
        <History job={job} />
      </div>
      <div>
        <Progress job={job} />
        {can('sla.view') && <JobSlaCard jobId={job.id} />}
        <Technicians job={job} />
      </div>
    </div>
  );
}

function Summary({ job }: { job: Job }) {
  const { t } = useI18n();
  const { can, formatDateTime } = useSession();
  const types = useJobTypes();
  const asset = useAsset(can('asset.view') && job.assetId ? job.assetId : null);
  const [editing, setEditing] = useState(false);
  return (
    <Card title={t('customer.details')} actions={can('job.edit') && isOpen(job) && <Button variant="secondary" onClick={() => setEditing(true)}>{t('job.editDetails')}</Button>}>
      <dl className="facts">
        {job.customerName && (<><dt>{t('customer.pick')}</dt><dd><Link to={`/customers/${job.customerId}`}><bdi>{job.customerName}</bdi></Link></dd></>)}
        {job.site?.address && (<><dt>{t('job.location')}</dt><dd><bdi>{job.site.address}</bdi></dd></>)}
        <dt>{t('job.type')}</dt><dd><bdi>{types.data?.find((x) => x.id === job.jobTypeId)?.name ?? '—'}</bdi></dd>
        {asset.data && job.assetId && (<><dt>{t('job.equipment')}</dt><dd><Link to={`/assets/${job.assetId}`}><Ltr>{asset.data.code}</Ltr> <bdi>{asset.data.name}</bdi></Link></dd></>)}
        <dt>{t('job.schedule')}</dt>
        <dd>{job.startsAt && job.endsAt ? <>{formatDateTime(job.startsAt)} – {formatDateTime(job.endsAt)}</> : t('job.unscheduled')}</dd>
        <dt>{t('job.priority')}</dt><dd>{t(`priority.${job.priority}`)}</dd>
        <dt>{t('common.description')}</dt><dd dir="auto">{job.description ?? '—'}</dd>
        {job.contractId && can('contract.view') && (<><dt>{t('job.contract')}</dt><dd><Link to={`/contracts/${job.contractId}`}>{t('common.open')}</Link></dd></>)}
        {job.cancellationReason && (<><dt>{t('common.reason')}</dt><dd dir="auto">{job.cancellationReason}</dd></>)}
      </dl>
      {editing && <JobDialog job={job} onClose={() => setEditing(false)} />}
    </Card>
  );
}

type Pending =
  | { kind: 'move'; rule: WorkflowTransition; target: string }
  | { kind: 'raise' } | { kind: 'resolve' } | { kind: 'reopen' };

function Progress({ job }: { job: Job }) {
  const { t, label } = useI18n();
  const { can } = useSession();
  const workflows = useWorkflows();
  const write = useWrite<Job>(['jobs']);
  const [pending, setPending] = useState<Pending | null>(null);
  const [text, setText] = useState('');
  const [exception, setException] = useState<string>(EXCEPTIONS[0]);
  const workflow: Workflow | undefined = workflows.data?.find((w) => w.id === job.workflowId);
  const statusName = (id: string) => workflow?.statuses.find((s) => s.id === id)?.label ?? '';
  // Every status change needs job.transition, and each move may name a second permission.
  const moves = can('job.transition')
    ? (workflow?.transitions ?? []).filter((r) => r.fromStatusId === job.status.id && can(r.permission))
    : [];
  const open = isOpen(job);
  const start = (next: Pending) => { setText(''); write.reset(); setPending(next); };
  const close = () => setPending(null);

  async function run(command: Parameters<typeof write.mutateAsync>[0]) {
    await write.mutateAsync(command);
    close();
  }
  const move = (rule: WorkflowTransition) =>
    commands.transitionJob(job.id, { version: job.version, toStatusId: rule.toStatusId, ...(text ? { reason: text } : {}) });

  return (
    <Card title={t('common.status')}>
      <p><StatusBadge job={job} /></p>
      {job.exceptionReason && <p dir="auto">{job.exceptionReason}</p>}
      <h3>{t('job.changeStatus')}</h3>
      <div className="actions">
        {moves.map((rule) => {
          const target = statusName(rule.toStatusId);
          const needsReason = rule.requiresReason || workflow?.statuses.find((s) => s.id === rule.toStatusId)?.category === 'cancelled';
          return (
            <Button key={rule.toStatusId} variant="secondary" disabled={write.isPending}
              onClick={() => (needsReason ? start({ kind: 'move', rule, target }) : void write.mutateAsync(move(rule)).catch(() => undefined))}>
              {t('job.moveTo', { status: target })}
            </Button>
          );
        })}
        {open && !job.exception && can('exception.raise') && <Button variant="secondary" onClick={() => start({ kind: 'raise' })}>{t('job.raise')}</Button>}
        {job.exception && can('exception.approve') && <Button variant="secondary" onClick={() => start({ kind: 'resolve' })}>{t('job.resolve')}</Button>}
        {!open && can('job.reopen') && <Button variant="secondary" onClick={() => start({ kind: 'reopen' })}>{t('job.reopen')}</Button>}
      </div>
      {!moves.length && open && <p className="hint">{t('job.noMoves')}</p>}
      {!pending && <ErrorNote error={write.error} />}
      {pending && (
        <Dialog onClose={close} title={pending.kind === 'move' ? t('job.moveTo', { status: pending.target }) : t(`job.${pending.kind}`)}>
          <ActionForm submit={t('common.save')} onCancel={close}
            onSubmit={() => run(
              pending.kind === 'move' ? move(pending.rule)
              : pending.kind === 'raise' ? commands.raiseException(job.id, { version: job.version, exception, reason: text })
              : pending.kind === 'resolve' ? commands.resolveException(job.id, { version: job.version, ...(text ? { note: text } : {}) })
              : commands.reopenJob(job.id, { version: job.version, reason: text }),
            )}>
            {pending.kind === 'raise' && (
              <Select label={t('job.exception')} value={exception} onChange={(e) => setException(e.target.value)}
                options={EXCEPTIONS.map((x) => [x, label('exception', x)])} />
            )}
            <TextArea label={t(pending.kind === 'resolve' ? 'common.notes' : 'common.reason')} required={pending.kind !== 'resolve'}
              maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
          </ActionForm>
        </Dialog>
      )}
    </Card>
  );
}

function Technicians({ job }: { job: Job }) {
  const { t } = useI18n();
  const { can, formatDateTime } = useSession();
  const people = usePeople();
  const write = useWrite<Job>(['jobs']);
  const [assigning, setAssigning] = useState<{ replacing?: string } | null>(null);
  const mayAssign = can('job.assign') && isOpen(job);
  return (
    <Card title={t('job.technicians')} actions={mayAssign && <Button variant="secondary" onClick={() => setAssigning({})}>{t('job.assign')}</Button>}>
      {!job.assignments.length && <Empty>{t('job.unassigned')}</Empty>}
      <ul className="plain">
        {job.assignments.map((a) => (
          <li key={a.userId}>
            <strong><bdi>{people.nameOf(a.userId)}</bdi></strong>
            <div className="hint">{formatDateTime(a.startsAt)} – {formatDateTime(a.endsAt)}</div>
            {mayAssign && (
              <div className="actions">
                <Button variant="link" onClick={() => setAssigning({ replacing: a.userId })}>{t('job.reassign')}</Button>
                <Button variant="link" onClick={() => write.mutate(commands.unassignJob(job.id, job.version, a.userId))}>{t('job.unassign')}</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <ErrorNote error={write.error} />
      {assigning && <AssignDialog job={job} {...assigning} onClose={() => setAssigning(null)} />}
    </Card>
  );
}

function Execution({ job }: { job: Job }) {
  const { t } = useI18n();
  const form = useFormResponse(job.id);
  const files = useAttachments(job.id);
  const [error, setError] = useState<unknown>(null);

  async function save(id: string, type: string) {
    setError(null);
    try {
      await saveFile(id, type, () => downloadAttachment(id));
    } catch (failure) {
      setError(failure);
    }
  }

  return (
    <>
      <Card title={t('job.form')}>
        <Loaded query={form}>
          {(data) => (data.fields.length ? <Answers key={data.version} job={job} form={data} /> : <Empty />)}
        </Loaded>
      </Card>
      <Card title={t('job.files')}>
        <Loaded query={files}>
          {(rows) => (rows.length ? (
            <ul className="plain">
              {rows.map((file) => (
                <li key={file.id} className="row">
                  <span>{t(`kind.${file.kind}` as 'kind.before')} {file.superseded && <Badge tone="danger">{t('job.superseded')}</Badge>}</span>
                  {file.state === 'stored'
                    ? <Button variant="link" onClick={() => void save(file.id, file.mimeType)}>{t('job.download')}</Button>
                    : <span className="hint">{t('job.pendingUpload')}</span>}
                </li>
              ))}
            </ul>
          ) : <Empty />)}
        </Loaded>
        <ErrorNote error={error} />
      </Card>
    </>
  );
}

/** What the technician measured, and what the customer said. Recorded in the field app. */
function SiteRecords({ job }: { job: Job }) {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const people = usePeople();
  const readings = useReadings(job.id);
  const survey = useSurvey(job.id);
  return (
    <>
      <Card title={t('job.readings')}>
        <Loaded query={readings}>
          {(rows) => (rows.length ? (
            <ul className="plain">
              {rows.map((r) => (
                <li key={r.id}>
                  <div className="row"><bdi>{r.name}</bdi><strong><Ltr>{r.value} {r.unit}</Ltr></strong></div>
                  <div className="hint">{formatDateTime(r.capturedAt)} · <bdi>{people.nameOf(r.recordedBy)}</bdi></div>
                </li>
              ))}
            </ul>
          ) : <Empty />)}
        </Loaded>
      </Card>
      <Card title={t('job.survey')}>
        <Loaded query={survey}>
          {({ survey: answer }) => (answer ? (
            <>
              <p><strong>{t('survey.score', { n: answer.rating })}</strong></p>
              {answer.comment && <p dir="auto">{answer.comment}</p>}
              <p className="hint">{formatDateTime(answer.capturedAt)}</p>
            </>
          ) : <Empty />)}
        </Loaded>
      </Card>
    </>
  );
}

/** The checklist. Photos and signatures are files, captured on site, so they only show here. */
function Answers({ job, form }: { job: Job; form: FormResponse }) {
  const { t } = useI18n();
  const { can } = useSession();
  const [answers, setAnswers] = useState<Record<string, unknown>>(form.answers);
  const write = useWrite(['jobs']);
  const editable = can('execution.edit') && isOpen(job);
  const set = (key: string, value: unknown) =>
    setAnswers((current) => {
      const next = { ...current };
      if (value === '' || value === undefined) delete next[key];
      else next[key] = value;
      return next;
    });
  const fields = form.fields.map((f) => {
    const name = <><bdi>{f.label}</bdi>{f.required && ' *'}</>;
    const value = answers[f.key];
    if (f.type === 'photo' || f.type === 'signature') {
      return <p key={f.key}>{name}: {form.missing.includes(f.key) ? '—' : <Badge tone="ok">{t('common.yes')}</Badge>}</p>;
    }
    if (f.type === 'checkbox') {
      return <Checkbox key={f.key} label={name} disabled={!editable} checked={value === true} onChange={(e) => set(f.key, e.target.checked)} />;
    }
    if (f.type === 'select') {
      return <Select key={f.key} label={name} disabled={!editable} value={(value as string) ?? ''} placeholder={t('common.none')}
        onChange={(e) => set(f.key, e.target.value)} options={(f.options ?? []).map((o) => [o, o])} />;
    }
    return <Field key={f.key} label={name} disabled={!editable} type={f.type === 'number' ? 'number' : 'text'} step="any" value={(value as string | number) ?? ''}
      onChange={(e) => set(f.key, f.type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value)} />;
  });
  if (!editable) return <>{fields}</>;
  return (
    <ActionForm submit={t('job.saveAnswers')} onSubmit={() => write.mutateAsync(commands.saveFormResponse(job.id, { version: form.version, answers }))}>
      {fields}
    </ActionForm>
  );
}

function ExtraWorkCard({ job }: { job: Job }) {
  const { t } = useI18n();
  const { can, formatMoney, me } = useSession();
  const people = usePeople();
  const list = useExtraWork(job.id);
  const write = useWrite(['jobs']);
  const [form, setForm] = useState({ description: '', amount: '' });
  return (
    <Card title={t('job.extraWork')}>
      <Loaded query={list}>
        {(rows) => (rows.length ? (
          <ul className="plain">
            {rows.map((row) => (
              <li key={row.id}>
                <div className="row">
                  <span dir="auto">{row.description}</span>
                  <span><Ltr>{formatMoney(row.amount)}</Ltr> <Badge tone={row.status}>{t(`extra.${row.status}`)}</Badge></span>
                </div>
                <div className="hint"><bdi>{people.nameOf(row.requestedBy)}</bdi></div>
                {row.decidedVia === 'portal' && <div className="hint">{t('extra.byCustomer')}</div>}
                {row.status === 'pending' && can('extra_work.approve') && (row.requestedBy !== me.user.id || me.roles.includes('tenant_admin')) && (
                  <div className="actions">
                    {(['approve', 'reject'] as const).map((decision) => (
                      <Button key={decision} variant={decision === 'approve' ? 'secondary' : 'danger'} disabled={write.isPending}
                        onClick={() => write.mutate(commands.decideExtraWork(row.id, decision, { version: row.version }))}>
                        {t(`job.${decision}`)}
                      </Button>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : <Empty />)}
      </Loaded>
      <ErrorNote error={write.error} />
      {can('extra_work.request') && isOpen(job) && (
        <>
          <h3>{t('job.requestExtra')}</h3>
          <ActionForm submit={t('common.add')} onSubmit={async () => {
            await write.mutateAsync(commands.requestExtraWork(job.id, form));
            setForm({ description: '', amount: '' });
          }}>
            <TextArea label={t('common.description')} required value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            <Field label={t('job.amount')} required inputMode="decimal" dir="ltr" pattern="\d{1,11}(\.\d{1,3})?" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
          </ActionForm>
        </>
      )}
    </Card>
  );
}

/** What the customer thought of the finished job. Nothing shows until they have said. */
function FeedbackCard({ job }: { job: Job }) {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const feedback = useJobFeedback(job.id, job.status.category === 'done');
  const given = feedback.data?.feedback;
  if (!given) return <ErrorNote error={feedback.error} />;
  return (
    <Card title={t('portal.feedback')}>
      <strong>{t('survey.score', { n: given.rating })}</strong>
      {given.comment && <p dir="auto">{given.comment}</p>}
      <div className="hint">{formatDateTime(given.createdAt)}</div>
    </Card>
  );
}

function History({ job }: { job: Job }) {
  const { t, label } = useI18n();
  const { formatDateTime } = useSession();
  const people = usePeople();
  const events = useJobEvents(job.id);
  return (
    <Card title={t('job.history')}>
      <Loaded query={events}>
        {(page) => (
          <ul className="plain">
            {page.items.map((event) => {
              const data = event.data as { reason?: string; userId?: string; by?: string };
              return (
                <li key={event.id}>
                  <strong>{label('event', event.kind)}</strong>
                  {data.userId && <> · <bdi>{people.nameOf(data.userId)}</bdi></>}
                  <div className="hint">{formatDateTime(event.at)} · <bdi>{people.nameOf(event.actorId) ?? t(data.by === 'customer' ? 'portal.customer' : 'audit.system')}</bdi></div>
                  {data.reason && <div dir="auto">{data.reason}</div>}
                </li>
              );
            })}
          </ul>
        )}
      </Loaded>
    </Card>
  );
}
