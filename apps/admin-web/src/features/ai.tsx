/** AI suggestions. Each is shown with where it comes from, and nothing happens until somebody accepts. */
import type { Permission, Suggestion } from '@core-field/shared-types';
import { MAX_MESSAGE_LENGTH, type RequestableKind, SUGGESTION_KINDS, SUGGESTION_STATUSES, type SuggestionKind } from '@core-field/validation';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { commands, useAiRuns, useAiSettings, useSuggestions, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { ActionForm, Badge, Button, Card, Dialog, Empty, ErrorNote, FilterBar, Loaded, PageHeader, Pager, Select, TextArea } from '../ui/index.js';
import { useListState } from '../ui/list-state.js';

/** The API decides; this only keeps buttons away that would be refused. */
const REVIEW: Record<SuggestionKind, Permission[]> = {
  lead_score: ['ai.review.leads'], lead_summary: ['ai.review.leads'], follow_up: ['ai.review.leads'], service_recommendation: ['ai.review.leads'],
  message_draft: ['ai.review', 'ai.review.dispatch', 'ai.review.leads'], job_summary: ['ai.review.dispatch'], sla_risk: ['ai.review.dispatch'], operational_insight: ['ai.review'],
};
export const AI_PERMISSIONS = ['ai.review', 'ai.review.dispatch', 'ai.review.leads'] as const satisfies readonly Permission[];
const REFRESH = ['ai', 'leads', 'messages'];

export function SuggestionList() {
  const { t } = useI18n();
  const { can } = useSession();
  const list = useListState({ sort: '', order: 'asc' });
  const { limit, cursor } = list.params();
  const status = list.get('status') || 'proposed';
  const found = useSuggestions({ status, kind: list.get('kind'), limit, cursor });
  return (
    <>
      <PageHeader title={t('nav.ai')} />
      <p className="hint">{t('ai.explain')}</p>
      {can('ai.review') && <AskCard kinds={['operational_insight']} />}
      <Card title={t('ai.suggestions')}>
        <FilterBar>
          <Select label={t('common.status')} value={status} onChange={(e) => list.set({ status: e.target.value })} options={SUGGESTION_STATUSES.map((s) => [s, t(`suggestionStatus.${s}`)])} />
          <Select label={t('ai.kind')} value={list.get('kind')} placeholder={t('common.all')} onChange={(e) => list.set({ kind: e.target.value })}
            options={SUGGESTION_KINDS.filter((k) => REVIEW[k].some((p) => can(p))).map((k) => [k, t(`suggestionKind.${k}`)])} />
        </FilterBar>
        <Loaded query={found}>
          {(page) => (
            <>
              {!page.items.length && <Empty />}
              <ul className="plain">{page.items.map((s) => <SuggestionItem key={s.id} suggestion={s} about />)}</ul>
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
    </>
  );
}

/** On a lead, job or customer: ask, and decide on what came back. */
export function SuggestionsCard({ targetId, kinds, open = true }: { targetId: string; kinds: RequestableKind[]; open?: boolean }) {
  const { t } = useI18n();
  const { can } = useSession();
  const mine = kinds.filter((k) => REVIEW[k].some((p) => can(p)));
  return mine.length ? <AskCard title={t('ai.suggestions')} targetId={targetId} kinds={open ? mine : []} list /> : null;
}

function AskCard({ title, targetId, kinds, list = false }: { title?: string; targetId?: string; kinds: RequestableKind[]; list?: boolean }) {
  const { t, label } = useI18n();
  const { me } = useSession();
  const settings = useAiSettings();
  const runs = useAiRuns(targetId ?? me.tenant.id);
  const found = useSuggestions({ targetId: targetId ?? me.tenant.id, limit: 10 }, list);
  const ask = useWrite(['ai']);
  const [asking, setAsking] = useState<RequestableKind | null>(null);
  const [wish, setWish] = useState('');
  const newest = runs.data?.items[0];
  const waiting = (kind: RequestableKind) => runs.data?.items.some((r) => r.kind === kind && r.status === 'queued') ?? false;
  const send = (kind: RequestableKind, instructions = '') =>
    commands.askAi({ kind, ...(targetId ? { targetId } : {}), ...(instructions.trim() ? { instructions: instructions.trim() } : {}) });
  return (
    <Card title={title ?? t('ai.insights')}>
      {settings.data && !settings.data.enabled && <p className="hint">{t('ai.off')}</p>}
      {settings.data?.enabled && (
        <div className="form-actions">
          {kinds.map((kind) => (
            <Button key={kind} variant="secondary" disabled={ask.isPending || waiting(kind)} onClick={() => (kind === 'message_draft' ? setAsking(kind) : ask.mutate(send(kind)))}>
              {waiting(kind) ? t('ai.preparing') : t(`askFor.${kind}`)}
            </Button>
          ))}
        </div>
      )}
      <ErrorNote error={ask.error} />
      {newest?.status === 'failed' && <p className="alert error" role="status">{t(`suggestionKind.${newest.kind}`)}: {label('aiError', newest.errorCode ?? 'UNAVAILABLE')}</p>}
      {list && <Loaded query={found}>{(page) => <ul className="plain">{page.items.map((s) => <SuggestionItem key={s.id} suggestion={s} />)}</ul>}</Loaded>}
      {asking && (
        <Dialog title={t(`askFor.${asking}`)} onClose={() => setAsking(null)}>
          <ActionForm submit={t('ai.ask')} onCancel={() => setAsking(null)} onSubmit={async () => {
            await ask.mutateAsync(send(asking, wish));
            setAsking(null);
            setWish('');
          }}>
            <TextArea label={t('ai.wish')} hint={t('ai.wishHint')} maxLength={500} value={wish} onChange={(e) => setWish(e.target.value)} />
          </ActionForm>
        </Dialog>
      )}
    </Card>
  );
}

const TARGETS = { lead: '/leads', job: '/jobs', customer: '/customers' } as const;

function SuggestionItem({ suggestion: s, about = false }: { suggestion: Suggestion; about?: boolean }) {
  const { t, label } = useI18n();
  const { formatDateTime } = useSession();
  const write = useWrite(REFRESH);
  const [open, setOpen] = useState<'accept' | 'reject' | null>(null);
  const [text, setText] = useState('');
  const draft = s.kind === 'message_draft' ? s.payload.body : null;
  const start = (dialog: 'accept' | 'reject') => { setText(dialog === 'accept' ? (draft ?? '') : ''); setOpen(dialog); };
  return (
    <li className="suggestion">
      <div className="row">
        <strong>{t(`suggestionKind.${s.kind}`)}</strong>
        <Badge tone={s.status === 'accepted' ? 'ok' : s.status === 'proposed' ? 'pending' : 'neutral'}>{t(`suggestionStatus.${s.status}`)}</Badge>
      </div>
      {about && s.targetEntity !== 'tenant' && s.targetName && <div><Link to={`${TARGETS[s.targetEntity]}/${s.targetId}`}><bdi>{s.targetName}</bdi></Link></div>}
      <Content suggestion={s} />
      <p className="hint">
        {s.source === 'rules' ? t('ai.byRule') : t('ai.byModel', { model: s.model ?? '' })} · {t('ai.confidence', { n: Math.round(s.confidence * 100) })} ·{' '}
        {s.status === 'proposed' ? t('ai.until', { time: formatDateTime(s.expiresAt) }) : s.reviewedBy ? <><bdi>{s.reviewedBy}</bdi>, {formatDateTime(s.reviewedAt!)}</> : formatDateTime(s.createdAt)}
      </p>
      <details>
        <summary>{t('ai.sources', { n: s.sourceRefs.length })}</summary>
        <ul>{s.sourceRefs.map((ref, i) => <li key={i}>{label('source', ref.entity)} <bdi>{ref.label}</bdi></li>)}</ul>
      </details>
      {s.reviewNote && <p dir="auto">{s.reviewNote}</p>}
      {s.status === 'proposed' && (
        <div className="form-actions">
          {s.canAccept && <Button onClick={() => start('accept')}>{t('ai.accept')}</Button>}
          <Button variant="secondary" onClick={() => start('reject')}>{t('ai.reject')}</Button>
        </div>
      )}
      {open && (
        <Dialog title={t(open === 'accept' ? 'ai.accept' : 'ai.reject')} onClose={() => setOpen(null)}>
          <ActionForm submit={t(open === 'accept' ? 'ai.confirmAccept' : 'ai.reject')} onCancel={() => setOpen(null)} onSubmit={async () => {
            const body = open === 'reject' ? (text.trim() ? { note: text.trim() } : {}) : draft !== null && text.trim() !== draft ? { body: text.trim() } : {};
            await write.mutateAsync(commands.decideSuggestion(s.id, open, body));
            setOpen(null);
          }}>
            {open === 'accept' && <p>{t(`onAccept.${s.kind}`)}</p>}
            {open === 'accept' && draft !== null && <TextArea label={t('messages.text')} required maxLength={MAX_MESSAGE_LENGTH} value={text} onChange={(e) => setText(e.target.value)} />}
            {open === 'reject' && <TextArea label={t('ai.why')} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />}
          </ActionForm>
        </Dialog>
      )}
    </li>
  );
}

function Content({ suggestion: s }: { suggestion: Suggestion }) {
  const { t } = useI18n();
  const { formatDay, formatDateTime } = useSession();
  switch (s.kind) {
    case 'lead_score':
      return <><p>{t('ai.score', { n: s.payload.score })}</p><ul dir="auto">{s.payload.reasons.map((r) => <li key={r}>{r}</li>)}</ul></>;
    case 'lead_summary': return <p className="lines" dir="auto">{s.payload.summary}</p>;
    case 'message_draft': return <blockquote className="lines" dir="auto">{s.payload.body}</blockquote>;
    case 'job_summary':
      return <><p className="lines" dir="auto">{s.payload.summary}</p>{s.payload.openPoints.length > 0 && <ul dir="auto">{s.payload.openPoints.map((p) => <li key={p}>{p}</li>)}</ul>}</>;
    case 'service_recommendation': return <><p dir="auto"><strong>{s.payload.service}</strong></p><p dir="auto">{s.payload.reason}</p></>;
    case 'follow_up':
      return <p>{t('ai.followUpOn', { day: formatDay(s.payload.on) })} {s.source === 'rules' ? t('ai.quietLead') : <span dir="auto">{s.payload.reason}</span>}</p>;
    case 'sla_risk': return <p>{t('ai.slaRisk', { target: t(`slaTarget.${s.payload.target}`), n: s.payload.usedPercent, time: formatDateTime(s.payload.dueAt) })}</p>;
    case 'operational_insight': return <><p dir="auto"><strong>{s.payload.title}</strong></p><p className="lines" dir="auto">{s.payload.insight}</p><p dir="auto">{s.payload.action}</p></>;
  }
}
