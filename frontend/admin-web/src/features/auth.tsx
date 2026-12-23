import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@core-field/validation';
import { type ReactNode, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import * as icons from '../../../design/icons.js';
import { useTheme } from '../../../design/theme.js';
import { publicApi } from '../api/resources.js';
import { useAuth } from '../app/session.js';
import { useI18n } from '../i18n/index.js';
import { BASE_DOMAIN } from '../tenant.js';
import { ActionForm, Button, Field, PageHeader, Select } from '../ui/index.js';

/** Email links carry the token in the fragment. Read it once, then clear the address bar. */
function useFragmentToken(): string {
  const token = useRef<string | null>(null);
  if (token.current === null) {
    token.current = new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '';
    if (token.current) window.history.replaceState(null, '', window.location.pathname);
  }
  return token.current;
}

function Page({ title, children }: { title: string; children: ReactNode }) {
  const { t, language, setLanguage } = useI18n();
  const { theme, toggle } = useTheme();
  const themeLabel = t(theme === 'dark' ? 'theme.toLight' : 'theme.toDark');
  return (
    <main className="auth">
      <div className="auth-tools">
        <Button variant="secondary" className="icon-only" aria-label={themeLabel} title={themeLabel} onClick={toggle}>
          <icons.Icon path={theme === 'dark' ? icons.sun : icons.moon} />
        </Button>
        <Button variant="secondary" lang={language === 'en' ? 'ar' : 'en'} onClick={() => setLanguage(language === 'en' ? 'ar' : 'en')}>
          {t('app.language')}
        </Button>
      </div>
      <p className="product">Core Field</p>
      <div className="card">
        <PageHeader title={title} />
        {children}
      </div>
    </main>
  );
}

const newPassword = {
  type: 'password',
  minLength: PASSWORD_MIN_LENGTH,
  maxLength: PASSWORD_MAX_LENGTH,
  required: true,
  autoComplete: 'new-password',
} as const;

export function Login({ expired }: { expired: boolean }) {
  const { t } = useI18n();
  const { signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  return (
    <Page title={t('auth.signIn')}>
      {expired && <p className="alert info" role="status">{t('auth.expired')}</p>}
      <ActionForm submit={t('auth.signIn')} onSubmit={() => signIn(email, password)}>
        <Field label={t('common.email')} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" />
        <Field label={t('auth.password')} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
      </ActionForm>
      <p><Link to="/forgot-password">{t('auth.forgot')}</Link></p>
    </Page>
  );
}

export function ForgotPassword() {
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  return (
    <Page title={t('auth.reset')}>
      <ActionForm submit={t('auth.sendLink')} onSubmit={async () => { await publicApi.forgotPassword(email); setSent(true); }}>
        <Field label={t('common.email')} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      </ActionForm>
      {sent && <p className="alert ok" role="status">{t('auth.sent')}</p>}
      <p><Link to="/login">{t('auth.back')}</Link></p>
    </Page>
  );
}

export function SetPassword({ purpose }: { purpose: 'password/reset' | 'invitation/accept' }) {
  const { t } = useI18n();
  const token = useFragmentToken();
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  return (
    <Page title={t(purpose === 'invitation/accept' ? 'auth.accept' : 'auth.choose')}>
      {done ? (
        <p>{t('auth.passwordSet')} <Link to="/login">{t('auth.signIn')}</Link></p>
      ) : (
        <ActionForm submit={t('auth.setPassword')} onSubmit={async () => { await publicApi.setPassword(purpose, token, password); setDone(true); }}>
          <Field label={t('auth.newPassword')} hint={t('auth.passwordHint', { n: PASSWORD_MIN_LENGTH })} value={password} onChange={(e) => setPassword(e.target.value)} {...newPassword} />
        </ActionForm>
      )}
    </Page>
  );
}

export function Signup() {
  const { t } = useI18n();
  const [form, setForm] = useState({
    company: '', slug: '', adminName: '', email: '', password: '', currency: 'AED',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  const [sent, setSent] = useState(false);
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm({ ...form, [key]: event.target.value });

  if (sent) {
    return <Page title={t('signup.check')}><p>{t('signup.sent', { email: form.email })}</p></Page>;
  }
  return (
    <Page title={t('signup.title')}>
      <ActionForm submit={t('signup.submit')} onSubmit={async () => { await publicApi.signup(form); setSent(true); }}>
        <Field label={t('signup.company')} value={form.company} onChange={set('company')} required maxLength={200} />
        <Field label={t('signup.slug')} hint={<bdi dir="ltr">{form.slug || 'your-company'}.{BASE_DOMAIN}</bdi>} value={form.slug} onChange={set('slug')} required minLength={3} maxLength={63} />
        <Field label={t('signup.yourName')} value={form.adminName} onChange={set('adminName')} required maxLength={200} />
        <Field label={t('common.email')} type="email" value={form.email} onChange={set('email')} required />
        <Field label={t('auth.password')} hint={t('auth.passwordHint', { n: PASSWORD_MIN_LENGTH })} value={form.password} onChange={set('password')} {...newPassword} />
        <Select label={t('settings.currency')} value={form.currency} onChange={set('currency')} options={Intl.supportedValuesOf('currency').map((c) => [c, c])} />
        <Field label={t('settings.timezone')} value={form.timezone} onChange={set('timezone')} required />
      </ActionForm>
    </Page>
  );
}

export function VerifySignup() {
  const { t } = useI18n();
  const token = useFragmentToken();
  const [loginUrl, setLoginUrl] = useState<string | null>(null);
  return (
    <Page title={t('signup.confirm')}>
      {loginUrl ? (
        <p>{t('signup.ready')} <a href={loginUrl}>{t('auth.signIn')}</a></p>
      ) : (
        <ActionForm submit={t('signup.finish')} onSubmit={async () => setLoginUrl((await publicApi.verifySignup(token)).loginUrl)}>
          {null}
        </ActionForm>
      )}
    </Page>
  );
}
