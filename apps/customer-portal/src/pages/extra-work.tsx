/** Extra work a customer is asked to agree to, and the confirmation that records the answer. */
import type { PortalExtraWork } from '@core-field/shared-types';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useCommand } from '../api.js';
import { usePortal } from '../context.js';
import { Badge, Button, Dialog, ErrorNote } from '../ui.js';

const TONES = { pending: 'warn', approved: 'ok', rejected: 'bad' } as const;
type Decision = 'approve' | 'reject';

export function ExtraWorkList({ items, showJob }: { items: PortalExtraWork[]; showJob?: boolean }) {
  const { t, money } = usePortal();
  const [asking, setAsking] = useState<{ item: PortalExtraWork; decision: Decision } | null>(null);
  return (
    <>
      <ul className="plain">
        {items.map((item) => (
          <li key={item.id}>
            <div className="row">
              <span dir="auto">{item.description}</span>
              <strong><bdi dir="ltr">{money(item.amount)}</bdi></strong>
            </div>
            <div className="hint">
              <Badge tone={TONES[item.status]}>{t(`extra.${item.status}`)}</Badge>
              {item.decidedByYou && <> {t('extra.byYou')}</>}
              {showJob && <> · <Link to={`/jobs/${item.jobId}`}>{t('job.title', { n: item.jobNumber })}</Link></>}
            </div>
            {item.canDecide && (
              <div className="actions">
                <Button onClick={() => setAsking({ item, decision: 'approve' })}>{t('extra.approve')}</Button>
                <Button variant="secondary" onClick={() => setAsking({ item, decision: 'reject' })}>{t('extra.reject')}</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {asking && <Confirm {...asking} onClose={() => setAsking(null)} />}
    </>
  );
}

/** The price is shown again here: what is confirmed is what was read. */
function Confirm({ item, decision, onClose }: { item: PortalExtraWork; decision: Decision; onClose: () => void }) {
  const { t, money } = usePortal();
  const command = useCommand();
  const [note, setNote] = useState('');
  const approving = decision === 'approve';
  return (
    <Dialog title={t(approving ? 'extra.approveTitle' : 'extra.rejectTitle')} onClose={onClose}>
      <p dir="auto">{item.description}</p>
      <p>{t(approving ? 'extra.approveText' : 'extra.rejectText', { amount: money(item.amount) })}</p>
      <form onSubmit={(event) => {
        event.preventDefault();
        command.mutate(
          { path: `/extra-work/${item.id}/${decision}`, body: { version: item.version, ...(note.trim() ? { note: note.trim() } : {}) } },
          { onSuccess: onClose },
        );
      }}>
        <label className="field">
          {t('extra.note')}
          <textarea dir="auto" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <ErrorNote error={command.error} />
        <div className="actions">
          <Button type="submit" disabled={command.isPending}>{t(approving ? 'extra.confirmApprove' : 'extra.confirmReject')}</Button>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
        </div>
      </form>
    </Dialog>
  );
}
