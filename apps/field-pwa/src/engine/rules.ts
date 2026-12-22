/** What the worker sees and may do: the server's copy of a job plus the work still waiting. */
import type { FormTemplate, SyncJob, Workflow } from '@core-field/shared-types';
import type { AttachmentKind, RequiredField } from '@core-field/validation';
import {
  type Catalog, type FieldConflict, type LocalJob, type Op, type OpOf, type Profile, type SyncMeta,
} from './types.js';

const DAY = 86_400_000;
export type Answers = Record<string, unknown>;

export const FINISHED: ReadonlySet<string> = new Set(['done', 'cancelled']);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Changes from one side are kept. Where both sides changed a field, a person chooses. */
export function mergeAnswers(base: Answers, mine: Answers, theirs: Answers) {
  const merged: Answers = {};
  const conflicts: FieldConflict[] = [];
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(theirs)])) {
    let value = theirs[key];
    if (!same(mine[key], base[key]) && !same(mine[key], theirs[key])) {
      if (same(theirs[key], base[key])) value = mine[key];
      else conflicts.push({ key, mine: mine[key], theirs: theirs[key] });
    }
    if (value !== undefined) merged[key] = value;
  }
  return { merged, conflicts };
}

export interface LocalFile {
  id: string;
  kind: AttachmentKind;
  fieldKey: string | null;
  /** Null once the server holds it and the phone dropped its copy. */
  op: OpOf<'attachment'> | null;
}

export interface JobView {
  job: SyncJob;
  ops: Op[];
  gone: boolean;
  changed: string[];
  /** The status as the worker left it. It is confirmed only when `waiting` is false. */
  status: SyncJob['status'];
  /** A status change is still on its way. */
  statusWaiting: boolean;
  /** Work is finished here, but the server has not confirmed it. */
  completionWaiting: boolean;
  answers: Answers;
  files: LocalFile[];
  form: FormTemplate | null;
  workflow: Workflow | null;
  conflicts: Op[];
}

export function viewJob(local: LocalJob, allOps: Op[], catalog: Catalog): JobView {
  const job = local.server;
  const ops = allOps.filter((op) => op.jobId === job.id);
  const workflow = catalog.workflows.find((w) => w.id === job.workflowId) ?? null;
  const moves = ops.filter((op): op is OpOf<'transition'> => op.type === 'transition');
  const last = moves.at(-1);
  const target = last && workflow?.statuses.find((s) => s.id === last.payload.toStatusId);
  const status = target ? { id: target.id, label: target.label, category: target.category } : job.status;
  const drafts = ops.filter((op): op is OpOf<'answers'> => op.type === 'answers');
  const answers = drafts.reduce<Answers>((current, op) => {
    // Only what the worker changed is laid over what the server has.
    const { merged, conflicts } = mergeAnswers(op.payload.base, op.payload.mine, current);
    for (const c of conflicts) {
      if (c.mine === undefined) delete merged[c.key];
      else merged[c.key] = c.mine;
    }
    return merged;
  }, job.answers);
  return {
    job, ops, workflow, answers, status,
    gone: local.gone,
    changed: local.changed,
    statusWaiting: moves.length > 0,
    completionWaiting: Boolean(last && target?.category === 'done'),
    form: catalog.forms.find((f) => f.id === job.formTemplateId) ?? null,
    files: [
      ...job.attachments.filter((a) => !ops.some((op) => op.type === 'attachment' && op.payload.id === a.id))
        .map((a) => ({ id: a.id, kind: a.kind, fieldKey: a.fieldKey, op: null })),
      ...ops.filter((op): op is OpOf<'attachment'> => op.type === 'attachment')
        .map((op) => ({ id: op.payload.id, kind: op.payload.kind, fieldKey: op.payload.fieldKey ?? null, op })),
    ],
    conflicts: ops.filter((op) => op.state === 'conflict'),
  };
}

export const signatureOf = (view: JobView) => view.files.filter((f) => f.kind === 'signature').at(-1) ?? null;

/** Required form fields still empty, the way the server will check them. */
export function missingFields(view: JobView): string[] {
  return (view.form?.fields ?? []).filter((field) => {
    if (!field.required) return false;
    if (field.type === 'signature') return !signatureOf(view);
    if (field.type === 'photo') return !view.files.some((f) => f.fieldKey === field.key);
    return field.type === 'checkbox' ? view.answers[field.key] !== true : view.answers[field.key] === undefined;
  }).map((field) => field.key);
}

export interface Move {
  toStatusId: string;
  label: string;
  category: string;
  requiresReason: boolean;
  /** What is still needed, such as "form:work_done". */
  missing: string[];
}

export function movesFrom(view: JobView, profile: Profile): Move[] {
  const { workflow, status, job } = view;
  if (!workflow || FINISHED.has(status.category) || job.exception || view.gone) return [];
  const missing: Record<RequiredField, () => string[]> = {
    form_complete: () => missingFields(view).map((key) => `form:${key}`),
    signature: () => (signatureOf(view) ? [] : ['signature']),
    description: () => (job.description ? [] : ['description']),
    schedule: () => (job.startsAt ? [] : ['schedule']),
    assignment: () => [],
  };
  return workflow.transitions.flatMap((rule) => {
    const target = workflow.statuses.find((s) => s.id === rule.toStatusId);
    const allowed = Boolean(profile.permissions[rule.permission]);
    // Cancelling is decided in the office, on current information.
    if (rule.fromStatusId !== status.id || !target?.active || !allowed || target.category === 'cancelled') return [];
    return [{
      toStatusId: target.id, label: target.label, category: target.category, requiresReason: rule.requiresReason,
      missing: rule.requiredFields.flatMap((name) => missing[name]?.() ?? [name]),
    }];
  });
}

/** Past the approved offline period the phone may neither show jobs nor start work (PO-06). */
export function windowExpired(meta: SyncMeta, now: number): boolean {
  return meta.lastSyncAt !== null && Math.max(now, meta.highWater) - meta.lastSyncAt > meta.windowDays * DAY;
}

export const windowEndsAt = (meta: SyncMeta) =>
  meta.lastSyncAt === null ? null : meta.lastSyncAt + meta.windowDays * DAY;

/** What the office changed, compared field by field with what the worker last had. */
export function officeChanges(before: SyncJob, after: SyncJob): string[] {
  const fields: Array<[string, (job: SyncJob) => unknown]> = [
    ['description', (j) => j.description],
    ['schedule', (j) => [j.startsAt, j.endsAt]],
    ['asset', (j) => j.asset?.id],
    ['site', (j) => [j.site?.address, j.customer, j.contact]],
    ['priority', (j) => j.priority],
    ['status', (j) => j.status.id],
    ['exception', (j) => j.exception],
    ['extraWork', (j) => j.scope.extraWork],
    ['answers', (j) => j.answers],
  ];
  return fields.filter(([, read]) => !same(read(before), read(after))).map(([name]) => name);
}
