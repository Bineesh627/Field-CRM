import { useState } from 'react';
import type { JobView } from '../engine/rules.js';
import { Alert, Button, Card, useFormat, useI18n } from '../ui.js';
import { Scanner } from './scanner.js';

export function AssetFacts({ asset }: { asset: { code: string; attributes: unknown; installedOn: string | null } }) {
  const { t } = useI18n();
  const format = useFormat();
  const attributes = Object.entries((asset.attributes ?? {}) as Record<string, unknown>)
    .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value));
  return (
    <dl className="facts">
      <dt>{t('asset.code')}</dt><dd><bdi dir="ltr">{asset.code}</bdi></dd>
      {asset.installedOn && <><dt>{t('asset.installed')}</dt><dd>{format.date(asset.installedOn)}</dd></>}
      {attributes.map(([name, value]) => [<dt key={`${name}-t`}><bdi>{name}</bdi></dt>, <dd key={name}><bdi>{String(value)}</bdi></dd>])}
    </dl>
  );
}

/** The equipment of a job, with a check that the worker stands in front of the right one. */
export function AssetCard({ view }: { view: JobView }) {
  const { t } = useI18n();
  const [scanning, setScanning] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const { asset } = view.job;
  if (!asset) return <Card title={t('asset.title')}><p className="hint">{t('asset.none')}</p></Card>;
  const match = code?.toLowerCase() === asset.code.toLowerCase();
  return (
    <Card title={t('asset.title')}>
      {asset.name && <p><strong dir="auto">{asset.name}</strong></p>}
      <AssetFacts asset={asset} />
      {code && <Alert tone={match ? 'ok' : 'error'}>{match ? t('asset.match') : t('asset.mismatch', { code })}</Alert>}
      {scanning
        ? <Scanner onCode={(value) => { setCode(value); setScanning(false); }} />
        : <Button variant="secondary" onClick={() => { setCode(null); setScanning(true); }}>{t('asset.check')}</Button>}
    </Card>
  );
}
