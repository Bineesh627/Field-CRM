import { Link } from 'react-router-dom';
import { useTheme } from '../../../design/theme.js';
import { deviceDescription, field, useField } from '../controller.js';
import { usePwa } from '../pwa.js';
import { Button, Page, useAction, useI18n } from '../ui.js';

export function AccountScreen() {
  const { t, language, setLanguage } = useI18n();
  const { profile, ops, holds } = useField();
  const { install } = usePwa();
  const { theme, toggle } = useTheme();
  const { busy, run, note } = useAction();
  const waiting = ops.length + holds.length > 0;
  return (
    <Page title={t('account.title')}>
      <section className="card">
        <dl className="facts">
          <dt>{t('account.name')}</dt><dd dir="auto">{profile?.name}</dd>
          <dt>{t('account.company')}</dt><dd dir="auto">{profile?.company}</dd>
          <dt>{t('account.phone')}</dt><dd><bdi dir="ltr">{deviceDescription().label}</bdi></dd>
        </dl>
        <p className="hint">{t('account.lock')}</p>
        <div className="actions">
          <Button variant="secondary" lang={language === 'en' ? 'ar' : 'en'} onClick={() => setLanguage(language === 'en' ? 'ar' : 'en')}>
            {t('app.language')}
          </Button>
          <Button variant="secondary" onClick={toggle}>{t(theme === 'dark' ? 'theme.toLight' : 'theme.toDark')}</Button>
          {install && <Button variant="secondary" onClick={() => void install()}>{t('app.install')}</Button>}
        </div>
      </section>
      <section className="card">
        <Button variant="danger" disabled={busy || waiting} onClick={() => void run(() => field.signOut())}>{t('account.signOut')}</Button>
        {waiting && <p className="hint">{t('account.waiting')}</p>}
        {note}
        {waiting && <p><Link to="/sign-in">{t('account.switch')}</Link> <span className="hint">{t('account.switchHint')}</span></p>}
      </section>
    </Page>
  );
}
