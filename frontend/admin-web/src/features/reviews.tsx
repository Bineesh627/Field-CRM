import type { HeldOperation, SyncReview, SyncReviewDetail } from '@core-field/shared-types';
import { REVIEW_STATUSES } from '@core-field/validation';
import { type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  commands, downloadHeldFile, useFormResponse, useReview, useReviews, useWorkflows, useWrite,
} from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import {
  ActionForm, Badge, Button, Card, DataTable, ErrorNote, FilterBar, Loaded, Ltr, PageHeader, Pager, Select, TextArea,
} from '../ui/index.js';
import { useListState } from '../ui/list-state.js';
import { saveFile } from './shared.js';

const TONES = { open: 'pending', accepted: 'approved', rejected: 'rejected' } as const;

function ReviewStatus({ review }: { review: SyncReview }) {
  const { t } = useI18n();
  return (
    <>
      <Badge tone={TONES[review.status]}>{t(`review.${review.status}`)}</Badge>
      {!review.complete && <> <Badge tone="pending">{t('review.incomplete')}</Badge></>}
    </>
  );
}

/** Work captured without a connection that could no longer be applied by itself. */
export function ReviewList() {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const list = useListState({ sort: '', order: 'desc' });
  const { limit, cursor } = list.params();
  const reviews = useReviews({ status: list.get('status'), limit, cursor });
  return (
    <>
      <PageHeader title={t('nav.reviews')} />
      <Card>
        <p className="hint">{t('review.hint')}</p>
        <FilterBar>
          <Select label={t('common.status')} value={list.get('status')} placeholder={t('common.all')} onChange={(e) => list.set({ status: e.target.value })}
            options={REVIEW_STATUSES.map((s) => [s, t(`review.${s}`)])} />
        </FilterBar>
        <Loaded query={reviews}>
          {(page) => (
            <>
              <DataTable<SyncReview>
                caption={t('nav.reviews')}
                rows={page.items}
                rowKey={(r) => r.id}
                empty={list.get('status') ? t('state.noMatches') : undefined}
                columns={[
                  { header: t('review.job'), cell: (r) => <Link to={`/reviews/${r.id}`}>{t('job.numbered', { n: r.jobNumber })}</Link> },
                  { header: t('review.by'), cell: (r) => <bdi>{r.submittedByName}</bdi> },
                  { header: t('common.reason'), cell: (r) => t(`review.reason.${r.reason}`) },
                  { header: t('common.date'), cell: (r) => formatDateTime(r.createdAt) },
                  { header: t('common.status'), cell: (r) => <ReviewStatus review={r} /> },
                ]}
              />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
    </>
  );
}

export function ReviewDetail() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const review = useReview(id);
  return (
    <Loaded query={review}>
      {(data) => (
        <>
          <PageHeader title={t('review.title', { n: data.jobNumber })} back={['/reviews', t('nav.reviews')]} />
          <div className="columns">
            <Captured review={data} />
            <Decision review={data} />
          </div>
        </>
      )}
    </Loaded>
  );
}

function Captured({ review }: { review: SyncReviewDetail }) {
  const { t, label } = useI18n();
  const { formatDateTime, formatMoney } = useSession();
  const workflows = useWorkflows();
  const form = useFormResponse(review.jobId);
  const [error, setError] = useState<unknown>(null);
  const statusName = (id: unknown) => workflows.data?.flatMap((w) => w.statuses).find((s) => s.id === id)?.label ?? '—';
  const fieldName = (key: string) => form.data?.fields.find((f) => f.key === key)?.label ?? key;

  function describe({ type, payload }: HeldOperation): ReactNode {
    const p = payload as Record<string, string | number | undefined>;
    switch (type) {
      case 'transition': return <><bdi>{statusName(p['toStatusId'])}</bdi>{p['reason'] && <> · <bdi>{p['reason']}</bdi></>}</>;
      case 'answers': return (
        <dl className="facts">
          {Object.entries(payload['answers'] as Record<string, unknown>).map(([key, value]) => [
            <dt key={`${key}-t`}><bdi>{fieldName(key)}</bdi></dt>,
            <dd key={key} dir="auto">{typeof value === 'boolean' ? t(value ? 'common.yes' : 'common.no') : String(value)}</dd>,
          ])}
        </dl>
      );
      case 'reading': return <><bdi>{p['name']}</bdi> <Ltr>{p['value']} {p['unit']}</Ltr></>;
      case 'extra_work': return <><bdi>{p['description']}</bdi> <Ltr>{formatMoney(String(p['amount']))}</Ltr></>;
      case 'survey': return <>{t('survey.score', { n: p['rating'] ?? '' })}{p['comment'] && <> · <bdi>{p['comment']}</bdi></>}</>;
      case 'attachment': {
        const file = review.files.find((f) => f.id === p['id']);
        return (
          <>
            {label('kind', String(p['kind']))}{p['signerName'] && <> · <bdi>{p['signerName']}</bdi></>}{' '}
            {file?.stored ? (
              <Button variant="link" onClick={() => {
                setError(null);
                saveFile(file.id, file.mimeType, () => downloadHeldFile(review.id, file.id)).catch(setError);
              }}>{t('job.download')}</Button>
            ) : <span className="hint">{t('job.pendingUpload')}</span>}
          </>
        );
      }
    }
  }

  return (
    <Card title={t('review.captured')}>
      <ul className="plain">
        {review.operations.map((operation) => {
          const result = review.outcome?.find((o) => o.id === operation.id);
          return (
            <li key={operation.id}>
              <div className="row">
                <strong>{t(`review.type.${operation.type}`)}</strong>
                {result && <Badge tone={result.applied ? 'approved' : 'rejected'}>{t(result.applied ? 'review.applied' : 'review.notApplied')}</Badge>}
              </div>
              <div>{describe(operation)}</div>
              <div className="hint">{formatDateTime(operation.capturedAt)}</div>
              {result?.reason && <div className="hint">{label('error', result.reason)}</div>}
            </li>
          );
        })}
      </ul>
      <ErrorNote error={error} />
    </Card>
  );
}

function Decision({ review }: { review: SyncReviewDetail }) {
  const { t } = useI18n();
  const { formatDateTime, me } = useSession();
  const write = useWrite(['reviews', 'jobs']);
  const [note, setNote] = useState('');
  const own = review.submittedBy === me.user.id && !me.roles.includes('tenant_admin');
  const decide = (decision: 'accept' | 'reject') =>
    write.mutateAsync(commands.resolveReview(review.id, { version: review.version, decision, ...(note.trim() ? { note: note.trim() } : {}) }));
  return (
    <Card title={t('common.status')}>
      <p><ReviewStatus review={review} /></p>
      <dl className="facts">
        <dt>{t('review.by')}</dt><dd><bdi>{review.submittedByName}</bdi></dd>
        <dt>{t('common.date')}</dt><dd>{formatDateTime(review.createdAt)}</dd>
        <dt>{t('common.reason')}</dt><dd>{t(`review.reason.${review.reason}`)}</dd>
        <dt>{t('review.job')}</dt><dd><Link to={`/jobs/${review.jobId}`}>{t('job.numbered', { n: review.jobNumber })}</Link></dd>
        {review.resolvedAt && <><dt>{t('review.decided')}</dt><dd>{formatDateTime(review.resolvedAt)}</dd></>}
        {review.resolutionNote && <><dt>{t('common.notes')}</dt><dd dir="auto">{review.resolutionNote}</dd></>}
      </dl>
      {review.status === 'open' && !review.complete && <p className="hint">{t('review.wait')}</p>}
      {review.status === 'open' && review.complete && !own && (
        <>
          <p className="hint">{t('review.acceptNote')}</p>
          <ActionForm submit={t('review.accept')} onSubmit={() => decide('accept')}>
            <TextArea label={t('common.notes')} hint={t('review.noteHint')} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          </ActionForm>
          <div className="actions"><Button variant="danger" disabled={write.isPending || !note.trim()} onClick={() => void decide('reject').catch(() => undefined)}>{t('review.reject')}</Button></div>
        </>
      )}
      {own && review.status === 'open' && <p className="hint">{t('error.SELF_APPROVAL_FORBIDDEN')}</p>}
      <ErrorNote error={write.error} />
    </Card>
  );
}
