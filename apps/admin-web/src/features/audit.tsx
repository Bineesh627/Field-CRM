import type { AuditEntry } from '@core-field/shared-types';
import { AUDIT_ACTIONS, AUDIT_ENTITIES } from '@core-field/validation';
import { useAuditLog } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { Button, Card, DataTable, FilterBar, Loaded, Ltr, PageHeader, Select } from '../ui/index.js';
import { useListState } from '../ui/list-state.js';
import { usePeople } from './shared.js';

export function AuditHistory() {
  const { t, label } = useI18n();
  const { formatDateTime } = useSession();
  const people = usePeople();
  const list = useListState({ sort: 'at', order: 'desc' });
  const log = useAuditLog({ entity: list.get('entity'), action: list.get('action'), userId: list.get('userId') });
  const items = log.data?.pages.flatMap((p) => p.items);
  return (
    <>
      <PageHeader title={t('nav.audit')} />
      <Card>
        <FilterBar>
          <Select label={t('audit.record')} value={list.get('entity')} placeholder={t('audit.entity.all')} onChange={(e) => list.set({ entity: e.target.value })}
            options={AUDIT_ENTITIES.map((e) => [e, label('entity', e)])} />
          <Select label={t('audit.action')} value={list.get('action')} placeholder={t('common.all')} onChange={(e) => list.set({ action: e.target.value })}
            options={AUDIT_ACTIONS.map((a) => [a, label('action', a)])} />
          <Select label={t('audit.by')} value={list.get('userId')} placeholder={t('common.all')} onChange={(e) => list.set({ userId: e.target.value })}
            options={people.list.map((u) => [u.id, u.name])} />
        </FilterBar>
        <Loaded query={{ ...log, data: items }}>
          {(rows) => (
            <DataTable<AuditEntry>
              caption={t('nav.audit')}
              rows={rows}
              rowKey={(r) => r.id}
              columns={[
                { header: t('audit.when'), cell: (r) => formatDateTime(r.at) },
                { header: t('audit.action'), cell: (r) => label('action', r.action) },
                { header: t('audit.by'), cell: (r) => <bdi>{r.actorType === 'user' ? people.nameOf(r.userId) : t(`audit.${r.actorType}`)}</bdi> },
                { header: t('audit.record'), cell: (r) => <>{label('entity', r.entity)} <Ltr>{r.entityId?.slice(0, 8)}</Ltr></> },
                {
                  header: t('audit.changes'),
                  cell: (r) => (r.changes && Object.keys(r.changes).length ? (
                    <details>
                      <summary>{t('audit.changes')}</summary>
                      <pre dir="ltr" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{JSON.stringify(r.changes, null, 2)}</pre>
                    </details>
                  ) : '—'),
                },
              ]}
            />
          )}
        </Loaded>
        {log.hasNextPage && <Button variant="secondary" disabled={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>{t('pager.more')}</Button>}
      </Card>
    </>
  );
}
