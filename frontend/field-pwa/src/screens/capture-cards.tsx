/** The parts of a job where the worker records something. */
import type { FormField } from '@core-field/shared-types';
import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { field, useField } from '../controller.js';
import { maybeSent } from '../engine/capture.js';
import { type JobView, type LocalFile, signatureOf } from '../engine/rules.js';
import { can, LocalError, type Op, type OpOf } from '../engine/types.js';
import { preparePhoto } from '../media.js';
import { Badge, Button, Card, Field, Form, Labelled, useAction, useFormat, useI18n } from '../ui.js';

/** Says whether something is with the office yet. Without an operation it is confirmed. */
export function OpBadge({ op }: { op: Op | null }) {
  const { t } = useI18n();
  if (!op) return <Badge tone="ok">{t('photo.sent')}</Badge>;
  return <Badge tone={op.state === 'conflict' ? 'danger' : 'warn'}>{t(`state.${op.state}`)}</Badge>;
}

function Undo({ op, name }: { op: Op; name: string }) {
  const { busy, run, note } = useAction();
  if (maybeSent(op)) return null;
  return (
    <>
      <Button variant="link" disabled={busy} aria-label={name} onClick={() => void run(() => field.act((c) => c.takeBack(op.id)))}>✕</Button>
      {note}
    </>
  );
}

/* Checklist */

function Answer({ view, item, locked }: { view: JobView; item: FormField; locked: boolean }) {
  const { t } = useI18n();
  const { run, note } = useAction();
  const stored = view.answers[item.key] as string | number | boolean | undefined;
  const [text, setText] = useState(stored === undefined ? '' : String(stored));
  const [checked, setChecked] = useState(stored === true);
  const typing = useRef(false);
  // The office may change an answer while it is on screen, but never under the worker's fingers.
  useEffect(() => {
    setChecked(stored === true);
    if (!typing.current) setText(stored === undefined ? '' : String(stored));
  }, [stored]);

  const save = (value: unknown) => run(() => field.capture.answer(view.job.id, item.key, value));
  const change = (value: string) => {
    typing.current = true;
    setText(value);
    if (item.type !== 'number') return void save(value.trim() ? value : undefined);
    const number = Number(value);
    if (value === '' || Number.isFinite(number)) void save(value === '' ? undefined : number);
  };
  const done = () => { typing.current = false; };

  if (item.type === 'checkbox') {
    return (
      <div>
        <label className="check">
          <input type="checkbox" checked={checked} disabled={locked}
            onChange={(e) => {
              const now = e.target.checked;
              // Shown at once, and taken back if it could not be stored.
              setChecked(now);
              void save(now ? true : item.required ? undefined : false).then((stored_) => stored_ || setChecked(!now));
            }} />
          <span dir="auto">{item.label}{item.required && <span className="hint"> · {t('common.required')}</span>}</span>
        </label>
        {note}
      </div>
    );
  }
  const common = { value: text, disabled: locked, onBlur: done };
  return (
    <div>
      <Labelled label={<span dir="auto">{item.label}</span>} required={item.required}>
        {item.type === 'select' ? (
          <select {...common} onChange={(e) => change(e.target.value)}>
            <option value="">{t('form.choose')}</option>
            {item.options!.map((option) => <option key={option}>{option}</option>)}
          </select>
        ) : item.type === 'number'
          ? <input {...common} type="number" step="any" inputMode="decimal" dir="ltr" onChange={(e) => change(e.target.value)} />
          : <textarea {...common} rows={2} dir="auto" maxLength={4000} onChange={(e) => change(e.target.value)} />}
      </Labelled>
      {note}
    </div>
  );
}

export function ChecklistCard({ view, locked }: { view: JobView; locked: boolean }) {
  const { t } = useI18n();
  const { busy, run, note } = useAction();
  const fields = view.form?.fields.filter((f) => f.type !== 'photo' && f.type !== 'signature') ?? [];
  if (!fields.length) return null;
  const draft = view.ops.some((op) => op.state === 'local');
  return (
    <Card title={t('form.title')}>
      {fields.map((item) => <Answer key={item.key} view={view} item={item} locked={locked} />)}
      {draft && !locked && (
        <div className="row">
          <span className="hint" role="status">{t('form.draft')}</span>
          <Button variant="secondary" disabled={busy} onClick={() => void run(() => field.act((c) => c.saveAnswers(view.job.id)))}>
            {t('form.send')}
          </Button>
        </div>
      )}
      {note}
    </Card>
  );
}

/* Photos */

function Thumbnail({ file, name, locked }: { file: LocalFile; name: string; locked: boolean }) {
  const { t } = useI18n();
  const [url, setUrl] = useState<string | null>(null);
  const waiting = file.op !== null;
  useEffect(() => {
    if (!waiting) return;
    let made: string | null = null;
    let gone = false;
    void field.blob(file.id).then((bytes) => {
      if (!bytes || gone) return;
      made = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
      setUrl(made);
    });
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [file.id, waiting]);
  return (
    <li>
      {waiting && url ? <img src={url} alt={name} /> : <span className="tile" aria-hidden="true">✓</span>}
      <span className="row">
        <OpBadge op={file.op} />
        {file.op && !locked && <Undo op={file.op} name={t('photo.remove')} />}
      </span>
    </li>
  );
}

function PhotoSlot({ view, kind, fieldKey, name, required, locked }: {
  view: JobView; kind: 'before' | 'after' | 'form'; fieldKey?: string; name: string; required?: boolean; locked: boolean;
}) {
  const { t } = useI18n();
  const { busy, run, note } = useAction();
  const files = view.files.filter((f) => (fieldKey ? f.fieldKey === fieldKey : f.kind === kind && !f.fieldKey));
  const add = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = [...(event.target.files ?? [])];
    // The same picture can be chosen again after an error.
    event.target.value = '';
    void run(async () => {
      for (const file of picked) {
        const photo = await preparePhoto(file);
        await field.act((c) => c.addPhoto(view.job.id, { kind, ...photo, ...(fieldKey ? { fieldKey } : {}) }));
      }
    });
  };
  return (
    <div className="slot">
      <h3><bdi>{name}</bdi>{required && <span className="hint"> · {t('common.required')}</span>}</h3>
      {files.length > 0 && <ul className="photos">{files.map((f) => <Thumbnail key={f.id} file={f} name={name} locked={locked} />)}</ul>}
      {!locked && (
        <label className={`btn secondary file ${busy ? 'busy' : ''}`}>
          {t('photo.add')}
          <input type="file" accept="image/*" multiple disabled={busy} aria-label={t('photo.addTo', { name })} onChange={add} />
        </label>
      )}
      {note}
    </div>
  );
}

export function PhotosCard({ view, locked }: { view: JobView; locked: boolean }) {
  const { t } = useI18n();
  const slots = (view.form?.fields ?? []).filter((f) => f.type === 'photo').map((f) => ({
    ...f, kind: /^before/i.test(f.key) ? 'before' as const : /^after/i.test(f.key) ? 'after' as const : 'form' as const,
  }));
  const extra = (kind: 'before' | 'after') =>
    !slots.some((s) => s.kind === kind) || view.files.some((f) => f.kind === kind && !f.fieldKey);
  return (
    <Card title={t('photo.title')}>
      {slots.map((s) => (
        <PhotoSlot key={s.key} view={view} kind={s.kind} fieldKey={s.key} name={s.label} required={s.required} locked={locked} />
      ))}
      {(['before', 'after'] as const).filter(extra).map((kind) => (
        <PhotoSlot key={kind} view={view} kind={kind} name={t(`photo.${kind}`)} locked={locked} />
      ))}
    </Card>
  );
}

/* Readings */

const UNITS = ['psi', 'bar', 'kPa', '°C', '°F', 'A', 'V', 'Hz', 'µF', 'Ω', '%', 'm/s'];

export function ReadingsCard({ view, locked }: { view: JobView; locked: boolean }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [unit, setUnit] = useState('');
  const waiting = view.ops.filter((op): op is OpOf<'reading'> => op.type === 'reading');
  const line = (r: { name: string; value: number; unit?: string | null }) =>
    <><span dir="auto">{r.name}</span> <strong><bdi dir="ltr">{r.value} {r.unit}</bdi></strong></>;
  return (
    <Card title={t('reading.title')}>
      <ul className="plain">
        {view.job.readings.map((r) => <li className="row" key={r.id}><span>{line(r)}</span><OpBadge op={null} /></li>)}
        {waiting.map((op) => (
          <li className="row" key={op.id}>
            <span>{line(op.payload)}</span>
            <span><OpBadge op={op} />{!locked && <Undo op={op} name={`${t('conflict.discard')}: ${op.payload.name}`} />}</span>
          </li>
        ))}
      </ul>
      {!locked && (
        <Form submit={t('common.add')} onSubmit={async () => {
          await field.act((c) => c.addReading(view.job.id, {
            name: name.trim(), value: Number(value), ...(unit.trim() ? { unit: unit.trim() } : {}),
          }));
          setName(''); setValue('');
        }}>
          <Field label={t('reading.name')} value={name} required maxLength={120} pattern=".*\S.*" onChange={(e) => setName(e.target.value)} />
          <div className="pair">
            <Field label={t('reading.value')} type="number" step="any" min={-999999999} max={999999999} inputMode="decimal" dir="ltr"
              value={value} required onChange={(e) => setValue(e.target.value)} />
            <Field label={t('reading.unit')} value={unit} maxLength={20} list="units" dir="ltr" onChange={(e) => setUnit(e.target.value)} />
          </div>
          <datalist id="units">{UNITS.map((u) => <option key={u} value={u} />)}</datalist>
        </Form>
      )}
    </Card>
  );
}

/* Parts from the van */

const plain = (qty: string) => (qty.includes('.') ? qty.replace(/\.?0+$/, '') : qty);

export function PartsCard({ view, locked }: { view: JobView; locked: boolean }) {
  const { t } = useI18n();
  const { catalog, ops } = useField();
  const [search, setSearch] = useState('');
  const [itemId, setItemId] = useState('');
  const [qty, setQty] = useState('1');
  const { van } = catalog;
  const used = view.job.partsUsed ?? [];
  const waiting = view.ops.filter((op): op is OpOf<'stock_use'> => op.type === 'stock_use');
  if (!van && !used.length && !waiting.length) return null;
  // What was used on any job but not sent yet has left the van too.
  const left = (item: { id: string; onHand: string }) => Number(ops.reduce((n, op) =>
    (op.type === 'stock_use' && op.payload.itemId === item.id ? n - Number(op.payload.qty) : n), Number(item.onHand)).toFixed(3));
  const words = search.trim().toLowerCase();
  const found = (van?.items ?? []).filter((i) =>
    i.id === itemId || (words ? `${i.sku} ${i.name}`.toLowerCase().includes(words) : Number(i.onHand) > 0)).slice(0, 50);
  const chosen = van?.items.find((i) => i.id === itemId);
  const line = (p: { sku: string; name: string; qty: string; unit: string }) =>
    <><bdi dir="ltr">{p.sku}</bdi> <span dir="auto">{p.name}</span> · <bdi dir="ltr">{plain(p.qty)} {p.unit}</bdi></>;
  return (
    <Card title={t('parts.title')}>
      <ul className="plain">
        {used.map((p) => (
          <li className="row" key={p.id}><span>{line(p)}</span>{p.held ? <Badge tone="warn">{t('parts.held')}</Badge> : <OpBadge op={null} />}</li>
        ))}
        {waiting.map((op) => (
          <li className="row" key={op.id}>
            <span>{line(op.payload)}</span>
            <span><OpBadge op={op} />{!locked && <Undo op={op} name={`${t('conflict.discard')}: ${op.payload.name}`} />}</span>
          </li>
        ))}
      </ul>
      {!locked && van && (
        <Form submit={t('parts.use')} onSubmit={async () => {
          if (!chosen) throw new LocalError('CHOOSE_PART');
          await field.act((c) => c.useStock(view.job.id, {
            itemId: chosen.id, locationId: van.locationId, qty: qty.trim(), sku: chosen.sku, name: chosen.name, unit: chosen.unit,
          }));
          setSearch(''); setItemId(''); setQty('1');
        }}>
          <Field label={t('parts.search')} type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          <Labelled label={t('parts.item')}>
            <select required value={itemId} onChange={(e) => setItemId(e.target.value)}>
              <option value="">{t('form.choose')}</option>
              {found.map((i) => <option key={i.id} value={i.id}>{`${i.sku} ${i.name} (${left(i)} ${i.unit})`}</option>)}
            </select>
          </Labelled>
          <Field label={t('parts.qty')} value={qty} required inputMode="decimal" dir="ltr" onChange={(e) => setQty(e.target.value)} />
          {chosen && Number(qty) > left(chosen) && <p className="hint">{t('parts.short')}</p>}
        </Form>
      )}
    </Card>
  );
}

/* Extra work */

export function ExtraWorkCard({ view, locked }: { view: JobView; locked: boolean }) {
  const { t } = useI18n();
  const format = useFormat();
  const { profile } = useField();
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const waiting = view.ops.filter((op): op is OpOf<'extra_work'> => op.type === 'extra_work');
  if (!profile || !can(profile, 'extra_work.request')) return null;
  const decimals = profile.currencyDecimals;
  const valid = new RegExp(`^\\d{1,11}${decimals ? `(\\.\\d{1,${decimals}})?` : ''}$`);
  return (
    <Card title={t('extra.title')}>
      <ul className="plain">
        {view.job.extraWork.map((e) => (
          <li className="row" key={e.id}>
            <span><span dir="auto">{e.description}</span> · {format.money(e.amount)}</span>
            <Badge tone={e.status}>{t(`extra.${e.status}`)}</Badge>
          </li>
        ))}
        {waiting.map((op) => (
          <li className="row" key={op.id}>
            <span><span dir="auto">{op.payload.description}</span> · {format.money(op.payload.amount)}</span>
            <span><OpBadge op={op} />{!locked && <Undo op={op} name={`${t('conflict.discard')}: ${op.payload.description}`} />}</span>
          </li>
        ))}
      </ul>
      {!locked && (
        <Form submit={t('extra.request')} onSubmit={async () => {
          if (!valid.test(amount.trim())) throw new LocalError('AMOUNT');
          await field.act((c) => c.requestExtraWork(view.job.id, { description: description.trim(), amount: amount.trim() }));
          setDescription(''); setAmount('');
        }}>
          <p className="hint">{t('extra.hint')}</p>
          <Field label={t('extra.description')} value={description} required maxLength={2000} pattern=".*\S.*" onChange={(e) => setDescription(e.target.value)} />
          <Field label={t('extra.amount', { currency: profile.currency })} value={amount} required inputMode="decimal" dir="ltr" onChange={(e) => setAmount(e.target.value)} />
        </Form>
      )}
    </Card>
  );
}

/* Signature and survey */

export function SignatureCard({ view, locked, onSign }: { view: JobView; locked: boolean; onSign: () => void }) {
  const { t } = useI18n();
  const current = signatureOf(view);
  const name = current?.op?.payload.signerName;
  const replaceable = !current || (current.op && !maybeSent(current.op));
  return (
    <Card title={t('sign.title')}>
      {current && <p className="row"><span>{t('sign.present')}{name && <> · <span dir="auto">{name}</span></>}</span><OpBadge op={current.op} /></p>}
      {!locked && replaceable && (
        <Button variant={current ? 'secondary' : 'primary'} onClick={onSign}>{t(current ? 'sign.again' : 'sign.open')}</Button>
      )}
    </Card>
  );
}

export function SurveyCard({ view }: { view: JobView }) {
  const { t } = useI18n();
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const waiting = view.ops.find((op) => op.type === 'survey') ?? null;
  if (view.job.surveyed || waiting) {
    return (
      <Card title={t('survey.title')}>
        <p className="row"><span>{t('survey.done')}</span><OpBadge op={waiting} /></p>
      </Card>
    );
  }
  return (
    <Card title={t('survey.title')}>
      <Form submit={t('survey.save')} onSubmit={() => field.act((c) =>
        c.survey(view.job.id, { rating, ...(comment.trim() ? { comment: comment.trim() } : {}) }))}>
        <fieldset className="rating">
          <legend>{t('survey.question')}</legend>
          {[1, 2, 3, 4, 5].map((n) => (
            <label key={n}>
              <input type="radio" name="rating" required checked={rating === n} aria-label={t('survey.rating', { n })} onChange={() => setRating(n)} />
              <span aria-hidden="true">{n}</span>
            </label>
          ))}
        </fieldset>
        <Field label={t('survey.comment')} value={comment} maxLength={2000} onChange={(e) => setComment(e.target.value)} />
      </Form>
    </Card>
  );
}
