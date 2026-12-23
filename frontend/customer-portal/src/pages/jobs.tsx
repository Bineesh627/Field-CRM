/** Where each job stands, how it got there, and what was done. */
import type { Page, PortalExtraWork, PortalJob, PortalJobDetail, PortalQuotation, PortalReport } from '@core-field/shared-types';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, BASE, useCommand, useGet } from '../api.js';
import { usePortal } from '../context.js';
import { Badge, Button, Card, ErrorNote, Loaded, PageTitle } from '../ui.js';
import { ExtraWorkList } from './extra-work.js';
import { QuotationItems } from './quotations.js';
import { WhatsAppConsentCard } from './whatsapp-consent.js';

function Status({ job }: { job: PortalJob }) {
  const { t } = usePortal();
  const { category, label } = job.status;
  return (
    <>
      {/* The company's own name for the status, and the fixed stage for other languages. */}
      <Badge tone={category === 'done' ? 'ok' : category === 'cancelled' ? 'bad' : 'neutral'}><bdi>{label}</bdi></Badge>{' '}
      <span className="hint">{t(`category.${category}`)}</span>
      {job.exception && <> <Badge tone="warn">{t(`exception.${job.exception}`)}</Badge></>}
    </>
  );
}

function JobRows({ jobs }: { jobs: PortalJob[] }) {
  const { t, dateTime, date } = usePortal();
  return (
    <ul className="plain">
      {jobs.map((job) => (
        <li key={job.id}>
          <div className="row">
            <Link to={`/jobs/${job.id}`}>{t('job.title', { n: job.number })} · <bdi>{job.type}</bdi></Link>
            <span><Status job={job} /></span>
          </div>
          <div className="hint">
            {job.completedAt ? date(job.completedAt) : job.startsAt ? dateTime(job.startsAt) : t('job.unscheduled')}
            {job.asset && <> · <bdi>{job.asset.name}</bdi></>}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Overview() {
  const { t, me } = usePortal();
  const extra = useGet<PortalExtraWork[]>('/extra-work', { live: true });
  const active = useGet<Page<PortalJob>>('/jobs?state=active&limit=50', { live: true });
  const quotations = useGet<Page<PortalQuotation>>('/quotations?limit=100', { live: true });
  const offers = quotations.data?.items.filter((q) => q.canDecide) ?? [];
  return (
    <>
      <PageTitle>{t('overview.welcome', { name: me?.customerName ?? '' })}</PageTitle>
      <Card title={t('overview.waiting')}>
        <Loaded query={extra}>
          {(items) => {
            const waiting = items.filter((item) => item.canDecide);
            if (waiting.length) return <ExtraWorkList items={waiting} showJob />;
            return offers.length ? null : <p className="hint">{t('overview.noneWaiting')}</p>;
          }}
        </Loaded>
        {offers.length > 0 && <QuotationItems items={offers} />}
        <ErrorNote error={quotations.error} />
      </Card>
      <Card title={t('overview.active')}>
        <Loaded query={active}>
          {(page) => (page.items.length ? <JobRows jobs={page.items} /> : <p className="hint">{t('overview.noneActive')}</p>)}
        </Loaded>
      </Card>
      <WhatsAppConsentCard />
    </>
  );
}

export function History() {
  const { t } = usePortal();
  const past = useInfiniteQuery({
    queryKey: ['history'],
    queryFn: ({ pageParam }) =>
      api<Page<PortalJob>>('GET', `/jobs?state=past&limit=25${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  return (
    <>
      <PageTitle>{t('history.title')}</PageTitle>
      <Card>
        <Loaded query={past}>
          {(data) => {
            const jobs = data.pages.flatMap((page) => page.items);
            return jobs.length ? <JobRows jobs={jobs} /> : <p className="hint">{t('state.empty')}</p>;
          }}
        </Loaded>
        {past.hasNextPage && (
          <Button variant="secondary" disabled={past.isFetchingNextPage} onClick={() => void past.fetchNextPage()}>
            {t('history.more')}
          </Button>
        )}
      </Card>
    </>
  );
}

export function JobScreen() {
  const { id = '' } = useParams();
  const { t } = usePortal();
  // A finished or cancelled job no longer moves.
  const [settled, setSettled] = useState(false);
  const job = useGet<PortalJobDetail>(`/jobs/${encodeURIComponent(id)}`, { live: !settled });
  const category = job.data?.status.category;
  const over = category === 'done' || category === 'cancelled';
  if (job.data && over !== settled) setSettled(over);
  return (
    <Loaded query={job}>
      {(data) => (
        <>
          <PageTitle>{t('job.title', { n: data.number })}</PageTitle>
          <Facts job={data} technicians={data.technicians} />
          <div className="actions">
            {category === 'done' && <Link className="btn primary" to={`/jobs/${data.id}/report`}>{t('job.report')}</Link>}
            <Link className="btn secondary" to={`/requests?job=${data.id}&n=${data.number}`}>{t('job.ask')}</Link>
          </div>
          {data.extraWork.length > 0 && (
            <Card title={t('extra.title')}><ExtraWorkList items={data.extraWork} /></Card>
          )}
          {category === 'done' && <Feedback job={data} />}
          <Timeline job={data} />
        </>
      )}
    </Loaded>
  );
}

function Facts({ job, technicians }: { job: PortalJob; technicians: string[] }) {
  const { t, dateTime } = usePortal();
  return (
    <Card>
      <dl className="facts">
        <dt>{t('job.status')}</dt><dd><Status job={job} /></dd>
        <dt>{t('job.scheduled')}</dt>
        <dd>{job.startsAt ? <>{dateTime(job.startsAt)}{job.endsAt && <> – {dateTime(job.endsAt)}</>}</> : t('job.unscheduled')}</dd>
        {job.completedAt && (<><dt>{t('job.completed')}</dt><dd>{dateTime(job.completedAt)}</dd></>)}
        {technicians.length > 0 && (<><dt>{t('job.technicians')}</dt><dd><bdi>{technicians.join(', ')}</bdi></dd></>)}
        {job.asset && (<><dt>{t('job.equipment')}</dt><dd><bdi>{job.asset.name}</bdi></dd></>)}
        {job.site && (<><dt>{t('job.site')}</dt><dd><bdi>{job.site.address}</bdi></dd></>)}
        {job.description && (<><dt>{t('job.description')}</dt><dd dir="auto">{job.description}</dd></>)}
      </dl>
    </Card>
  );
}

function Timeline({ job }: { job: PortalJobDetail }) {
  const { t, dateTime } = usePortal();
  return (
    <Card title={t('job.progress')}>
      <ol className="plain timeline">
        {job.timeline.map((entry) => (
          <li key={entry.id}>
            <strong>{t(`timeline.${entry.kind}`)}</strong>
            {entry.category && <> · {t(`category.${entry.category}`)}</>}
            {entry.technician && <> · <bdi>{entry.technician}</bdi></>}
            {entry.decision && <> · {t(`extra.${entry.decision}`)}</>}
            {entry.exception && <> · {t(`exception.${entry.exception}`)}</>}
            <div className="hint">{dateTime(entry.at)}</div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Feedback({ job }: { job: PortalJobDetail }) {
  const { t } = usePortal();
  const command = useCommand();
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  if (job.feedback) {
    return (
      <Card title={t('feedback.title')}>
        <p>{t('feedback.thanks')}</p>
        <p><strong>{t('feedback.score', { n: job.feedback.rating })}</strong></p>
        {job.feedback.comment && <p dir="auto">{job.feedback.comment}</p>}
      </Card>
    );
  }
  return (
    <Card title={t('feedback.title')}>
      <form onSubmit={(event) => {
        event.preventDefault();
        command.mutate({
          path: `/jobs/${job.id}/feedback`,
          body: { rating, ...(comment.trim() ? { comment: comment.trim() } : {}) },
        });
      }}>
        <fieldset className="rating">
          <legend>{t('feedback.rating')}</legend>
          {[1, 2, 3, 4, 5].map((n) => (
            <label key={n}>
              <input type="radio" name="rating" required checked={rating === n} onChange={() => setRating(n)} />
              <span aria-label={t('feedback.score', { n })}>{n}</span>
            </label>
          ))}
        </fieldset>
        <label className="field">
          {t('feedback.comment')}
          <textarea dir="auto" rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />
        </label>
        <ErrorNote error={command.error} />
        <Button type="submit" disabled={command.isPending || !rating}>{t('feedback.send')}</Button>
      </form>
    </Card>
  );
}

export function ReportScreen() {
  const { id = '' } = useParams();
  const { t, dateTime } = usePortal();
  const report = useGet<PortalReport>(`/jobs/${encodeURIComponent(id)}/report`);
  return (
    <Loaded query={report}>
      {(data) => (
        <>
          <PageTitle actions={<Button variant="secondary" onClick={() => window.print()}>{t('report.print')}</Button>}>
            {t('report.title', { n: data.job.number })}
          </PageTitle>
          <Facts job={data.job} technicians={data.technicians} />
          {data.answers.length > 0 && (
            <Card title={t('report.details')}>
              <dl className="facts">
                {data.answers.map((answer) => (
                  <div className="pair" key={answer.label}>
                    <dt dir="auto">{answer.label}</dt>
                    <dd dir="auto">{typeof answer.value === 'boolean' ? t(answer.value ? 'value.yes' : 'value.no') : String(answer.value)}</dd>
                  </div>
                ))}
              </dl>
            </Card>
          )}
          {data.files.length > 0 && (
            <Card title={t('report.photos')}>
              <div className="photos">
                {data.files.map((file) => {
                  const url = `${BASE}/jobs/${data.job.id}/files/${file.id}`;
                  const title = [t(`report.${file.kind}`), file.label].filter(Boolean).join(' · ');
                  return (
                    <figure key={file.id}>
                      {file.mimeType.startsWith('image/')
                        ? <img src={url} alt={title} loading="lazy" />
                        : <a href={url}>{t('report.document')}</a>}
                      <figcaption>
                        <bdi>{title}</bdi>
                        <span className="hint">
                          {file.signerName && <> · {t('report.signedBy', { name: file.signerName })}</>}
                          {' · '}{dateTime(file.capturedAt)}
                        </span>
                      </figcaption>
                    </figure>
                  );
                })}
              </div>
            </Card>
          )}
          {data.readings.length > 0 && (
            <Card title={t('report.readings')}>
              <ul className="plain">
                {data.readings.map((r, i) => (
                  <li key={i} className="row">
                    <bdi>{r.name}</bdi>
                    <bdi dir="ltr">{r.value} {r.unit}</bdi>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {data.extraWork.length > 0 && (
            <Card title={t('extra.title')}><ExtraWorkList items={data.extraWork} /></Card>
          )}
          <Link to={`/jobs/${data.job.id}`}>{t('common.back')}</Link>
        </>
      )}
    </Loaded>
  );
}
