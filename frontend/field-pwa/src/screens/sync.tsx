import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { field, useField } from '../controller.js';
import { windowEndsAt } from '../engine/rules.js';
import type { Op } from '../engine/types.js';
import { Alert, Badge, Button, Card, Page, useAction, useFormat, useI18n } from '../ui.js';
import { OpBadge } from './capture-cards.js';

function useSpace(changed: unknown): string | null {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    void navigator.storage?.estimate?.().then(({ usage, quota }) => {
      const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;
      if (usage !== undefined && quota) setText(`${mb(usage)} / ${mb(quota)}`);
    });
  }, [changed]);
  return text;
}

export function SyncScreen() {
  const { t, label } = useI18n();
  const format = useFormat();
  const { ops, holds, jobs, meta, syncing, online, catalog } = useField();
  const { run, note } = useAction();
  const space = useSpace(ops.length);
  const blocked = meta.session === 'device_revoked' || meta.session === 'account_disabled';
  const until = windowEndsAt(meta);
  const number = (jobId: string) => jobs.find((j) => j.id === jobId)?.server.number;
  const name = (op: Op) => t(op.type === 'attachment' && op.payload.kind === 'signature' ? 'op.signature' : `op.${op.type}`);
  const detail = (op: Op) => {
    if (op.type === 'reading' || op.type === 'stock_use') return op.payload.name;
    if (op.type !== 'transition') return null;
    return catalog.workflows.flatMap((w) => w.statuses).find((s) => s.id === op.payload.toStatusId)?.label;
  };
  const save = async () => {
    const url = URL.createObjectURL(await field.exportWork());
    const link = document.createElement('a');
    link.href = url;
    link.download = 'unsent-work.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return (
    <Page title={t('sync.title')}>
      <section className="card">
        <dl className="facts">
          <dt>{t('sync.last')}</dt><dd>{meta.lastSyncAt ? format.dateTime(meta.lastSyncAt) : t('sync.never')}</dd>
          {until && <><dt>{t('sync.until')}</dt><dd>{format.dateTime(until)}</dd></>}
          {space && <><dt>{t('sync.space')}</dt><dd><bdi dir="ltr">{space}</bdi></dd></>}
        </dl>
        {!blocked && (
          <Button disabled={syncing || !online} onClick={() => void run(() => field.sync(true))}>
            {t(syncing ? 'sync.running' : 'sync.now')}
          </Button>
        )}
        {note}
        <p className="hint">{t('sync.keepOpen')}</p>
      </section>
      {!ops.length && !holds.length && <Alert tone="ok">{t('sync.allSent')}</Alert>}
      {ops.length > 0 && (
        <Card title={t('sync.waiting')}>
          <ul className="plain">
            {ops.map((op) => (
              <li className="row" key={op.id}>
                <span>
                  <Link to={`/jobs/${op.jobId}`}>{t('jobs.number', { number: number(op.jobId) ?? '' })}</Link>
                  {' · '}{name(op)}{detail(op) && <> · <span dir="auto">{detail(op)}</span></>}
                </span>
                {blocked ? <Badge tone="danger">{t('state.blocked')}</Badge> : <OpBadge op={op} />}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {holds.length > 0 && (
        <Card title={t('sync.toSupervisor')}>
          <ul className="plain">
            {holds.map((hold) => (
              <li className="row" key={hold.id}>
                <span>{t('jobs.number', { number: number(hold.jobId) ?? '' })}</span>
                <Badge tone="warn">{t('state.queued')}</Badge>
                {hold.error && <Alert tone="error">{label('conflict', hold.error.code, hold.error.message)}</Alert>}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {(blocked || holds.some((h) => h.error)) && ops.length + holds.length > 0 && (
        <Button variant="secondary" onClick={() => void run(save)}>{t('sync.export')}</Button>
      )}
      {catalog.reviews.length > 0 && (
        <Card title={t('sync.reviews')}>
          <ul className="plain">
            {catalog.reviews.map((review) => (
              <li key={review.id}>
                <span className="row">
                  <span>{t('jobs.number', { number: review.jobNumber })} · {t(`reason.${review.reason}`)}</span>
                  <Badge tone={review.status}>{t(`review.${review.status}`)}</Badge>
                </span>
                {review.note && <p className="hint" dir="auto">{review.note}</p>}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
}
