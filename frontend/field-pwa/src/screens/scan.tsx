import type { Asset, Page as PageOf } from '@core-field/shared-types';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { field, useField } from '../controller.js';
import { can } from '../engine/types.js';
import { Alert, Badge, Card, Page, useI18n } from '../ui.js';
import { AssetFacts } from './asset.js';
import { Scanner } from './scanner.js';

/** Looks on the phone first. The server is asked only when the phone does not know the code. */
export function ScanScreen() {
  const { t } = useI18n();
  const { jobs, online, profile, expired } = useField();
  const [code, setCode] = useState<string | null>(null);
  const [remote, setRemote] = useState<Asset[] | null>(null);
  const known = expired ? [] : jobs.filter((job) => job.server.asset);
  const wanted = code?.toLowerCase() ?? '';
  const exact = known.filter((job) => job.server.asset!.code.toLowerCase() === wanted);
  const found = !code ? [] : exact.length ? exact
    : known.filter((job) => `${job.server.asset!.code} ${job.server.asset!.name ?? ''}`.toLowerCase().includes(wanted));

  async function look(value: string) {
    setCode(value);
    setRemote(null);
    const here = known.some((job) => `${job.server.asset!.code} ${job.server.asset!.name ?? ''}`.toLowerCase().includes(value.toLowerCase()));
    if (here || !online || !profile || !can(profile, 'asset.view')) return;
    const result = await field.api.call<PageOf<Asset>>('GET', `/api/v1/assets?limit=10&q=${encodeURIComponent(value.slice(0, 100))}`)
      .catch(() => null);
    if (result) setRemote(result.items);
  }

  return (
    <Page title={t('scan.title')}>
      <section className="card"><Scanner onCode={(value) => void look(value)} /></section>
      {found.map((job) => (
        <Card key={job.id} title={job.server.asset!.name ?? job.server.asset!.code}>
          <AssetFacts asset={job.server.asset!} />
          <Link to={`/jobs/${job.id}`}>{t('jobs.number', { number: job.server.number })}</Link>{' '}
          <Badge tone={job.server.status.category}>{job.server.status.label}</Badge>
        </Card>
      ))}
      {remote?.map((asset) => (
        <Card key={asset.id} title={asset.name}>
          <p className="hint">{t('scan.online')}</p>
          <AssetFacts asset={asset} />
        </Card>
      ))}
      {code && !found.length && !remote?.length && (
        <Alert>{t(remote ? 'scan.notFoundOnline' : 'scan.notFound', { code })}</Alert>
      )}
    </Page>
  );
}
