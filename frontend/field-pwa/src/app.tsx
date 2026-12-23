import { CLOCK_TOLERANCE_MS } from '@core-field/validation';
import { type ReactNode, useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import * as icons from '../../design/icons.js';
import { field, useField } from './controller.js';
import { AccountScreen } from './screens/account.js';
import { JobScreen } from './screens/job.js';
import { JobsScreen } from './screens/jobs.js';
import { ScanScreen } from './screens/scan.js';
import { SyncScreen } from './screens/sync.js';
import { usePwa } from './pwa.js';
import { Alert, Button, Field, Form, Page, useI18n } from './ui.js';

export function SignIn() {
  const { t, language, setLanguage } = useI18n();
  const { meta, profile } = useField();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  return (
    <Page title={t('login.title')}>
      {profile && meta.session === 'sign_in' && <Alert>{t('net.signIn')}</Alert>}
      <section className="card">
        <Form submit={t('login.submit')} onSubmit={() => field.signIn(email, password).then(() => navigate('/jobs'))}>
          <Field label={t('login.email')} type="email" dir="ltr" value={email} required autoComplete="username"
            onChange={(e) => setEmail(e.target.value)} />
          <Field label={t('login.password')} type="password" dir="ltr" value={password} required autoComplete="current-password"
            onChange={(e) => setPassword(e.target.value)} />
        </Form>
        <p className="hint">{t('login.online')}</p>
      </section>
      <Button variant="link" lang={language === 'en' ? 'ar' : 'en'} onClick={() => setLanguage(language === 'en' ? 'ar' : 'en')}>
        {t('app.language')}
      </Button>
    </Page>
  );
}

/** Warns before the phone is full, while there is still room to finish a job. */
function useLowSpace(changed: unknown): boolean {
  const [low, setLow] = useState(false);
  useEffect(() => {
    void navigator.storage?.estimate?.().then(({ usage = 0, quota }) => {
      if (quota) setLow(quota - usage < 50 * 1024 * 1024);
    });
  }, [changed]);
  return low;
}

/** What the worker must know on every screen. */
function Notices() {
  const { t } = useI18n();
  const { meta, online, outcome, expired, ops } = useField();
  const { update } = usePwa();
  const { pathname } = useLocation();
  const low = useLowSpace(ops.length);
  const skew = Math.abs(meta.clockSkewMs);
  return (
    <div className="notices">
      {meta.session === 'device_revoked' && <Alert tone="error">{t('net.revoked')}</Alert>}
      {meta.session === 'account_disabled' && <Alert tone="error">{t('net.disabled')}</Alert>}
      {meta.session === 'sign_in' && pathname !== '/sign-in' && (
        <Alert tone="warn">{t('net.signIn')} <Link to="/sign-in">{t('login.submit')}</Link></Alert>
      )}
      {expired && <Alert tone="warn">{t('net.expired', { days: meta.windowDays })}</Alert>}
      {!online && !expired && <Alert>{t('net.offline')}</Alert>}
      {online && (outcome === 'failed' || outcome === 'offline') && <Alert tone="warn">{t('sync.failed')}</Alert>}
      {skew > CLOCK_TOLERANCE_MS && <Alert tone="warn">{t('net.clock', { minutes: Math.round(skew / 60_000) })}</Alert>}
      {low && <Alert tone="warn">{t('net.space')}</Alert>}
      {update && <Alert>{t('app.update')} <Button variant="link" onClick={update}>{t('app.updateNow')}</Button></Alert>}
    </div>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const { ops, holds } = useField();
  const waiting = ops.length + holds.length;
  return (
    <div className="shell">
      <a className="skip" href="#main">{t('app.skip')}</a>
      <Notices />
      <main id="main" tabIndex={-1}>{children}</main>
      <nav className="bar" aria-label={t('nav.main')}>
        <NavLink to="/jobs" end><icons.Icon path={icons.jobs} />{t('nav.jobs')}</NavLink>
        <NavLink to="/scan"><icons.Icon path={icons.scan} />{t('nav.scan')}</NavLink>
        <NavLink to="/sync">
          <icons.Icon path={icons.sync} />
          {t('nav.sync')}
          {waiting > 0 && <span className="count" aria-label={t('jobs.waitingCount', { count: waiting })}>{waiting}</span>}
        </NavLink>
        <NavLink to="/account"><icons.Icon path={icons.team} />{t('nav.account')}</NavLink>
      </nav>
    </div>
  );
}

export function App() {
  const { t } = useI18n();
  const { phase } = useField();
  if (phase === 'loading') return <main><p role="status">{t('common.loading')}</p></main>;
  if (phase === 'signed_out') return <main><SignIn /></main>;
  return (
    <Shell>
      <Routes>
        <Route path="/jobs/:id" element={<JobScreen />} />
        <Route path="/scan" element={<ScanScreen />} />
        <Route path="/sync" element={<SyncScreen />} />
        <Route path="/account" element={<AccountScreen />} />
        <Route path="/sign-in" element={<SignIn />} />
        <Route path="/jobs" element={<JobsScreen />} />
        {/* Not "/": that would be /field without the slash, which the service worker does not cover. */}
        <Route path="*" element={<Navigate to="/jobs" replace />} />
      </Routes>
    </Shell>
  );
}
