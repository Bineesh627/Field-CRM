import type { Device } from '@core-field/shared-types';
import { useState } from 'react';
import { commands, useDevices, useWrite } from '../api/resources.js';
import { useSession } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { ActionForm, Badge, Button, Card, DataTable, Dialog, Loaded, Ltr, PageHeader, Pager } from '../ui/index.js';
import { useListState } from '../ui/list-state.js';
import { StaffTabs } from './staff.js';

/** Phones that use the field app. Blocking one ends its session at once. */
export function DeviceList() {
  const { t } = useI18n();
  const { formatDateTime } = useSession();
  const list = useListState({ sort: '', order: 'desc' });
  const { limit, cursor } = list.params();
  const devices = useDevices({ limit, cursor });
  const write = useWrite(['devices']);
  const [blocking, setBlocking] = useState<Device | null>(null);
  return (
    <>
      <PageHeader title={t('nav.staff')} />
      <StaffTabs />
      <Card title={t('device.title')}>
        <p className="hint">{t('device.hint')} <Ltr>{`${window.location.origin}/field/`}</Ltr></p>
        <Loaded query={devices}>
          {(page) => (
            <>
              <DataTable<Device>
                caption={t('device.title')}
                rows={page.items}
                rowKey={(d) => d.id}
                columns={[
                  { header: t('common.name'), cell: (d) => <bdi>{d.userName}</bdi> },
                  { header: t('device.device'), cell: (d) => <bdi>{d.label ?? d.platform ?? '—'}</bdi> },
                  { header: t('device.registered'), cell: (d) => formatDateTime(d.registeredAt) },
                  { header: t('device.lastSeen'), cell: (d) => (d.lastSeenAt ? formatDateTime(d.lastSeenAt) : '—') },
                  { header: t('common.status'), cell: (d) => <Badge tone={d.revokedAt ? 'danger' : 'ok'}>{t(d.revokedAt ? 'device.blocked' : 'common.active')}</Badge> },
                  {
                    header: t('common.actions'),
                    cell: (d) => !d.revokedAt && (
                      <Button variant="link" aria-label={`${t('device.block')} ${d.userName}`} onClick={() => { write.reset(); setBlocking(d); }}>{t('device.block')}</Button>
                    ),
                  },
                ]}
              />
              <Pager {...list.pager(page.nextCursor)} />
            </>
          )}
        </Loaded>
      </Card>
      {blocking && (
        <Dialog title={t('device.block')} onClose={() => setBlocking(null)}>
          <ActionForm submit={t('device.block')} onCancel={() => setBlocking(null)} onSubmit={async () => {
            await write.mutateAsync(commands.revokeDevice(blocking.id));
            setBlocking(null);
          }}>
            <p><strong><bdi>{blocking.userName}</bdi></strong> · <bdi>{blocking.label ?? blocking.platform}</bdi></p>
            <p>{t('device.blockNote')}</p>
          </ActionForm>
        </Dialog>
      )}
    </>
  );
}
