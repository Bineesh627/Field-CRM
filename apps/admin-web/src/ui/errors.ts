import { ApiFailure } from '../api/client.js';
import { MESSAGES, type MessageKey } from '../i18n/messages.js';
import { useI18n } from '../i18n/index.js';

/** Server messages are English, so known codes are translated and the rest shown as sent. */
export function useErrorText() {
  const { t, language } = useI18n();
  return (error: unknown): string => {
    if (!(error instanceof ApiFailure)) return t('error.network');
    const key = `error.${error.code}`;
    // English keeps the server's sentence, which is often more exact than the general one.
    const known = language === 'ar' && Object.hasOwn(MESSAGES, key) ? t(key as MessageKey) : error.message;
    const missing = (error.details['missing'] as string[] | undefined)?.map((item) =>
      Object.hasOwn(MESSAGES, `requirement.${item}`) ? t(`requirement.${item}` as MessageKey) : item,
    );
    if (missing?.length) return `${known} ${t('job.missing', { items: missing.join(', ') })}`;
    return error.fields.length ? `${known} ${t('error.check', { fields: error.fields.join(', ') })}` : known;
  };
}
