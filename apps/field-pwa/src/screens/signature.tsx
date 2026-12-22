import { type PointerEvent, useEffect, useRef, useState } from 'react';
import { field } from '../controller.js';
import type { JobView } from '../engine/rules.js';
import { LocalError } from '../engine/types.js';
import { canvasBytes } from '../media.js';
import { Button, Dialog, Field, useAction, useFormat, useI18n } from '../ui.js';

/** The customer sees what they sign for, and exactly that is stored with the signature. */
export function SignatureDialog({ view, onClose }: { view: JobView; onClose: () => void }) {
  const { t } = useI18n();
  const format = useFormat();
  // Frozen when the dialog opens: a sync meanwhile must not change what was agreed.
  const [shown] = useState(() => ({ version: view.job.version, scope: view.job.scope }));
  const [asset] = useState(view.job.asset);
  const [name, setName] = useState('');
  const [drawn, setDrawn] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { busy, run, note } = useAction();

  const clear = () => {
    const element = canvas.current!;
    const context = element.getContext('2d')!;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, element.width, element.height);
    context.strokeStyle = '#10192b';
    context.lineWidth = 4;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    setDrawn(false);
  };
  useEffect(clear, []);

  const point = (event: PointerEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return [
      ((event.clientX - box.left) / box.width) * event.currentTarget.width,
      ((event.clientY - box.top) / box.height) * event.currentTarget.height,
    ] as const;
  };
  const start = (event: PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const context = event.currentTarget.getContext('2d')!;
    context.beginPath();
    context.moveTo(...point(event));
  };
  const move = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const context = event.currentTarget.getContext('2d')!;
    context.lineTo(...point(event));
    context.stroke();
    if (!drawn) setDrawn(true);
  };

  async function save() {
    const done = await run(async () => {
      if (!drawn) throw new LocalError('SIGNATURE_EMPTY');
      const bytes = await canvasBytes(canvas.current!, 'image/png');
      await field.act((c) => c.sign(view.job.id, { bytes, signerName: name, shown }));
    });
    if (done) onClose();
  }

  return (
    <Dialog title={t('sign.title')} onClose={onClose}>
      <p>{t('sign.agree')}</p>
      <div className="scope">
        <strong>{view.job.typeName}</strong>
        {shown.scope.description && <p dir="auto">{shown.scope.description}</p>}
        {asset && <p dir="auto">{asset.name} <bdi dir="ltr">({asset.code})</bdi></p>}
        {shown.scope.extraWork.map((work) => (
          <p key={work.id} dir="auto">
            {t('sign.extra', { amount: format.money(work.amount) })}
            {' · '}{view.job.extraWork.find((e) => e.id === work.id)?.description}
          </p>
        ))}
      </div>
      <Field label={t('sign.name')} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} autoComplete="off" />
      <canvas ref={canvas} className="pad" width={900} height={360} role="img" aria-label={t('sign.pad')}
        onPointerDown={start} onPointerMove={move} />
      {note}
      <div className="actions">
        <Button disabled={busy} onClick={() => void save()}>{t('sign.save')}</Button>
        <Button variant="secondary" onClick={clear}>{t('sign.clear')}</Button>
      </div>
    </Dialog>
  );
}
