/** A customer's own choice about WhatsApp messages. What they read here is what is kept as their consent. */
import type { PortalWhatsAppConsent } from '@core-field/shared-types';
import { CONSENT_PURPOSES, consentWording } from '@core-field/validation';
import { useCommand, useGet } from '../api.js';
import { usePortal } from '../context.js';
import { Badge, Button, Card, ErrorNote } from '../ui.js';

export function WhatsAppConsentCard() {
  const { t, me, language } = usePortal();
  const consent = useGet<PortalWhatsAppConsent>('/whatsapp-consent');
  const command = useCommand();
  const now = consent.data;
  // Also without WhatsApp in use, while there is something to stop.
  if (!now || !(now.inUse || now.service === 'granted' || now.marketing === 'granted')) return null;
  const choose = (purpose: string, agreed: boolean) => command.mutate({ path: '/whatsapp-consent', body: { purpose, agreed, language } });
  return (
    <Card title={t('whatsapp.title')}>
      {now.phone ? <p className="hint">{t('whatsapp.number')} <bdi dir="ltr">+{now.phone}</bdi></p> : <p className="hint">{t('whatsapp.noNumber')}</p>}
      <ul className="plain">
        {CONSENT_PURPOSES.map((purpose) => {
          const agreed = now[purpose] === 'granted';
          const possible = now.inUse && now.phone && (purpose === 'service' || now.service !== 'withdrawn');
          return (
            <li key={purpose}>
              <div className="row">
                <strong>{t(`whatsapp.${purpose}`)}</strong>
                <Badge tone={agreed ? 'ok' : 'neutral'}>{t(agreed ? 'whatsapp.on' : 'whatsapp.off')}</Badge>
              </div>
              <p>{consentWording(purpose, language, me?.companyName ?? '')}</p>
              {!agreed && possible && <Button disabled={command.isPending} onClick={() => choose(purpose, true)}>{t(`whatsapp.agree.${purpose}`)}</Button>}
              {/* Before anything was agreed too: they may still be answered, and may not want that. */}
              {(agreed || (purpose === 'service' && now.service !== 'withdrawn' && now.phone)) && (
                <> <Button variant="secondary" disabled={command.isPending} onClick={() => choose(purpose, false)}>{t(`whatsapp.stop.${purpose}`)}</Button></>
              )}
              {purpose === 'marketing' && !agreed && now.service === 'withdrawn' && <p className="hint">{t('whatsapp.serviceFirst')}</p>}
            </li>
          );
        })}
      </ul>
      <ErrorNote error={command.error} />
    </Card>
  );
}
