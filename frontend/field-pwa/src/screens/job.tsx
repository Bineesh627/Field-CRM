import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { field, useField } from '../controller.js';
import { FINISHED, type JobView, type Move, movesFrom, viewJob } from '../engine/rules.js';
import { Alert, Button, Card, Field, Page, useAction, useFormat, useI18n } from '../ui.js';
import { AssetCard } from './asset.js';
import {
  ChecklistCard, ExtraWorkCard, PartsCard, PhotosCard, ReadingsCard, SignatureCard, SurveyCard,
} from './capture-cards.js';
import { ConflictCard } from './conflict.js';
import { StatusBadge, SyncBadge } from './jobs.js';
import { SignatureDialog } from './signature.js';

function Details({ view }: { view: JobView }) {
  const { t, label } = useI18n();
  const format = useFormat();
  const { job } = view;
  const phone = (value: string) => <a href={`tel:${value.replace(/[^+\d]/g, '')}`}><bdi dir="ltr">{value}</bdi></a>;
  const located = job.site?.lat != null && job.site.lng != null;
  return (
    <Card title={job.typeName}>
      <dl className="facts">
        {job.startsAt && <><dt>{t('job.schedule')}</dt><dd>{format.dateTime(job.startsAt)}{job.endsAt && ` – ${format.time(job.endsAt)}`}</dd></>}
        <dt>{t('job.priority')}</dt><dd>{label('priority', job.priority)}</dd>
        {job.description && <><dt>{t('job.description')}</dt><dd className="lines"><bdi>{job.description}</bdi></dd></>}
        {job.customer && <><dt>{t('job.customer')}</dt><dd><span dir="auto">{job.customer.name}</span> {job.customer.phone && phone(job.customer.phone)}</dd></>}
        {job.contact && <><dt>{t('job.contact')}</dt><dd><span dir="auto">{job.contact.name}</span> {job.contact.phone && phone(job.contact.phone)}</dd></>}
        {job.site?.address && (
          <><dt>{t('job.address')}</dt><dd><bdi>{job.site.label && <strong>{job.site.label}: </strong>}{job.site.address}</bdi></dd></>
        )}
      </dl>
      {/* Opens the phone's own maps app. Nothing is loaded from a map service here. */}
      {located && <a className="btn secondary" href={`geo:${job.site!.lat},${job.site!.lng}?q=${job.site!.lat},${job.site!.lng}`}>{t('job.map')}</a>}
    </Card>
  );
}

function NextStep({ view, moves }: { view: JobView; moves: Move[] }) {
  const { t, label } = useI18n();
  const { busy, run, note } = useAction();
  const [reason, setReason] = useState('');
  const name = (need: string) =>
    need.startsWith('form:') ? (view.form?.fields.find((f) => f.key === need.slice(5))?.label ?? need.slice(5)) : label('need', need);
  if (!moves.length) return null;
  return (
    <section className="next" aria-label={t('job.next')}>
      {moves.some((m) => m.requiresReason) && <Field label={t('common.reason')} value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />}
      {moves.map((move) => (
        <div key={move.toStatusId}>
          <Button disabled={busy || move.missing.length > 0}
            onClick={() => void run(() => field.act((c) => c.move(view.job.id, move.toStatusId, reason || undefined)))}>
            {move.category === 'done' ? t('job.finish') : t('job.moveTo', { status: move.label })}
          </Button>
          {move.missing.length > 0 && <p className="hint">{t('job.stillNeeded', { items: move.missing.map(name).join(', ') })}</p>}
        </div>
      ))}
      {note}
    </section>
  );
}

/** Finished here and confirmed by the office are two different things, and look different. */
function Completion({ view }: { view: JobView }) {
  const { t } = useI18n();
  const { busy, run, note } = useAction();
  const last = view.ops.filter((op) => op.type === 'transition').at(-1);
  if (view.completionWaiting) {
    const sent = last!.body !== null && last!.state !== 'conflict';
    return (
      <Alert tone="warn">
        <p><strong>{t('job.waiting')}.</strong> {t('job.completionWaiting')}</p>
        {!sent && (
          <Button variant="secondary" disabled={busy} onClick={() => void run(() => field.act((c) => c.takeBack(last!.id)))}>
            {t('job.takeBackCompletion')}
          </Button>
        )}
        {note}
      </Alert>
    );
  }
  return view.job.status.category === 'done' && !view.statusWaiting ? <Alert tone="ok">{t('job.done')}</Alert> : null;
}

export function JobScreen() {
  const { id } = useParams();
  const { t, label } = useI18n();
  const { jobs, ops, catalog, profile, expired, meta } = useField();
  const [signing, setSigning] = useState(false);
  const local = jobs.find((job) => job.id === id);
  if (!local || !profile || (expired && !ops.some((op) => op.jobId === id))) {
    return <Page title={t('jobs.title')}><Alert>{t('jobs.notFound')}</Alert><Link to="/jobs">{t('common.back')}</Link></Page>;
  }
  const view = viewJob(local, ops, catalog);
  const { job, status } = view;
  const blocked = expired || view.gone || meta.session === 'device_revoked' || meta.session === 'account_disabled';
  const locked = blocked || FINISHED.has(status.category);
  return (
    <Page title={t('jobs.number', { number: job.number })}>
      <Link to="/jobs">{t('common.back')}</Link>
      <p className="badges">
        <StatusBadge view={view} />
        <SyncBadge view={view} />
      </p>
      <Completion view={view} />
      {view.changed.length > 0 && (
        <Alert tone="warn">
          {t('job.changed', { items: view.changed.map((c) => label('change', c)).join(', ') })}{' '}
          <Button variant="link" onClick={() => void field.act((c) => c.dismissChanges(job.id))}>{t('job.gotIt')}</Button>
        </Alert>
      )}
      {job.exception && <Alert tone="warn">{t('job.exception')}</Alert>}
      {!blocked && view.conflicts.map((op) => <ConflictCard key={op.id} view={view} op={op} onSign={() => setSigning(true)} />)}
      <Details view={view} />
      <AssetCard view={view} />
      <ChecklistCard view={view} locked={locked} />
      <PhotosCard view={view} locked={locked} />
      <ReadingsCard view={view} locked={locked} />
      <PartsCard view={view} locked={locked} />
      <ExtraWorkCard view={view} locked={locked} />
      <SignatureCard view={view} locked={locked} onSign={() => setSigning(true)} />
      {!blocked && <SurveyCard view={view} />}
      {!locked && <NextStep view={view} moves={movesFrom(view, profile)} />}
      {signing && <SignatureDialog view={view} onClose={() => setSigning(false)} />}
    </Page>
  );
}
