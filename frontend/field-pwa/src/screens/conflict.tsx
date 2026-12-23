import { useState } from 'react';
import { field } from '../controller.js';
import type { JobView } from '../engine/rules.js';
import type { Op } from '../engine/types.js';
import { Button, Card, useAction, useI18n } from '../ui.js';

const RETRYABLE = new Set([
  'TRANSITION_REQUIREMENTS_MISSING', 'JOB_ON_EXCEPTION', 'TRANSITION_NOT_ALLOWED', 'UPLOAD_REJECTED', 'FORBIDDEN',
  'ITEM_ARCHIVED', 'LOCATION_ARCHIVED', 'NOT_FOUND',
]);

/** The server refused something. Nothing is lost, and nothing goes on until the worker decides. */
export function ConflictCard({ view, op, onSign }: { view: JobView; op: Op; onSign: () => void }) {
  const { t, label } = useI18n();
  const { busy, run, note } = useAction();
  const [choices, setChoices] = useState<Record<string, 'mine' | 'theirs'>>({});
  const [sure, setSure] = useState(false);
  const error = op.error!;
  const isSignature = op.type === 'attachment' && op.payload.kind === 'signature';
  const outdated = error.code === 'SIGNATURE_OUTDATED' || error.code === 'SIGNATURE_SUPERSEDED';
  const show = (value: unknown): string =>
    value === undefined ? t('form.empty') : value === true ? t('form.yes') : value === false ? t('form.no') : typeof value === 'number' ? String(value) : (value as string);
  const act = (work: () => Promise<unknown>) => void run(work);

  return (
    <Card title={t('conflict.title')} tone="attention">
      <p><strong>{t(isSignature ? 'op.signature' : `op.${op.type}`)}</strong></p>
      {error.fields ? (
        <>
          <p>{t('conflict.fields')}</p>
          {error.fields.map(({ key, mine, theirs }) => (
            <fieldset key={key}>
              <legend dir="auto">{view.form?.fields.find((f) => f.key === key)?.label ?? key}</legend>
              {(['mine', 'theirs'] as const).map((side) => (
                <label className="check" key={side}>
                  <input type="radio" name={`${op.id}-${key}`} checked={choices[key] === side}
                    onChange={() => setChoices({ ...choices, [key]: side })} />
                  <span dir="auto">{t(`conflict.${side}`, { value: show(side === 'mine' ? mine : theirs) })}</span>
                </label>
              ))}
            </fieldset>
          ))}
          <Button disabled={busy || error.fields.some((f) => !choices[f.key])}
            onClick={() => act(() => field.act((c) => c.resolveAnswers(op.id, choices)))}>
            {t('conflict.apply')}
          </Button>
        </>
      ) : (
        <p>{label('conflict', error.code, error.message, { status: error.server?.status ?? '' })}</p>
      )}
      {error.missing && <p>{t('job.stillNeeded', { items: error.missing.join(', ') })}</p>}
      {note}
      <div className="actions">
        {outdated && <Button onClick={onSign}>{t('conflict.resign')}</Button>}
        {RETRYABLE.has(error.code) && (
          <Button variant="secondary" disabled={busy} onClick={() => act(() => field.act((c) => c.retry(op.id)))}>{t('conflict.retry')}</Button>
        )}
        {op.type !== 'stock_use' && (<Button variant="secondary" disabled={busy} onClick={() => act(() => field.act((c) => c.sendToSupervisor(op.jobId)))}>
          {t('conflict.supervisor')}
</Button>)}
        {sure ? (
          <span className="row">
            {t('conflict.discardSure')}
            <Button variant="danger" disabled={busy} onClick={() => act(() => field.act((c) => c.takeBack(op.id)))}>{t('conflict.discard')}</Button>
            <Button variant="secondary" onClick={() => setSure(false)}>{t('common.cancel')}</Button>
          </span>
        ) : !error.fields && <Button variant="danger" onClick={() => setSure(true)}>{t('conflict.discard')}</Button>}
      </div>
    </Card>
  );
}
