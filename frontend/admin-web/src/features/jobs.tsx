import type { Job } from '@core-field/shared-types';
import { PRIORITIES, STATUS_CATEGORIES } from '@core-field/validation';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useJobs } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { Badge, Button, Card, Checkbox, DataTable, Field, FilterBar, Loaded, Ltr, PageHeader, Pager, Select } from '../ui/index.js';
import { useDebounced, useListState } from '../ui/list-state.js';
import { JobDialog, StatusBadge, usePeople } from './shared.js';

export function JobList() {
  const { t, label } = useI18n();
  const { can, formatDateTime } = useSession();
  const list = useListState({ sort: 'createdAt', order: 'desc' });
  const people = usePeople();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const jobs = useJobs(list.params({
    q: useDebounced(list.get('q')), category: list.get('category'), priority: list.get('priority'),
    assignedTo: list.get('assignedTo'), open: list.get('open'),
  }));
  const filtered = ['q', 'category', 'priority', 'assignedTo', 'open'].some((k) => list.get(k));

  return (
    <>
      <PageHeader title={t('nav.jobs')} actions={can('job.create') && <Button onClick={() => setCreating(true)}>{t('job.new')}</Button>} />
      <Card>
        <FilterBar>
          <Field label={t('job.search')} type="search" value={list.get('q')} onChange={(e) => list.set({ q: e.target.value })} />
          <Select label={t('job.stage')} value={list.get('category')} placeholder={t('common.all')} onChange={(e) => list.set({ category: e.target.value })}
            options={STATUS_CATEGORIES.map((c) => [c, label('category', c)])} />
          <Select label={t('job.priority')} value={list.get('priority')} placeholder={t('common.all')} onChange={(e) => list.set({ priority: e.target.value })}
            options={PRIORITIES.map((p) => [p, label('priority', p)])} />
          {can('user.view') && (
            <Select label={t('job.technician')} value={list.get('assignedTo')} placeholder={t('common.all')} onChange={(e) => list.set({ assignedTo: e.target.value })}
              options={people.assignable.map((u) => [u.id, u.name])} />
          )}
          <Checkbox label={t('job.openOnly')} checked={list.get('open') === 'true'} onChange={(e) => list.set({ open: e.target.checked ? 'true' : '' })} />
        </FilterBar>
        <Loaded query={jobs}>
          {(page) => (
            <>
              <DataTable<Job>
                caption={t('nav.jobs')}
                rows={page.items}
                rowKey={(j) => j.id}
                sorting={list.sorting}
                empty={filtered ? t('state.noMatches') : undefined}
                columns={[
                  { header: t('job.number'), sort: 'number', cell: (j) => <Link to={`/jobs/${j.id}`}><Ltr>#{j.number}</Ltr></Link> },
                  can('customer.view') && { header: t('customer.pick'), cell: (j) => <bdi>{j.customerName ?? '—'}</bdi> },
                  { header: t('job.schedule'), sort: 'startsAt', cell: (j) => (j.startsAt ? formatDateTime(j.startsAt) : t('job.unscheduled')) },
                  { header: t('job.technicians'), cell: (j) => (j.assignments.length ? j.assignments.map((a) => people.nameOf(a.userId)).join('، ') : <span className="hint">{t('job.unassigned')}</span>) },
                  { header: t('job.priority'), sort: 'priority', cell: (j) => <Badge tone={j.priority}>{t(`priority.${j.priority}`)}</Badge> },
                  { header: t('common.status'), cell: (j) => <StatusBadge job={j} /> },
                ]}
              />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {creating && <JobDialog onClose={() => setCreating(false)} onSaved={(job) => void navigate(`/jobs/${job.id}`)} />}
    </>
  );
}
