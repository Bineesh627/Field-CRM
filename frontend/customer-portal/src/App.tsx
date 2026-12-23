import type { PortalMe } from '@core-field/shared-types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { BrowserRouter, Link, NavLink, Route, Routes } from 'react-router-dom';
import * as icons from '../../design/icons.js';
import { useTheme } from '../../design/theme.js';
import { api, ApiFailure, onSessionEnded } from './api.js';
import { PortalProvider, usePortal } from './context.js';
import { InvoiceScreen, Invoices } from './pages/invoices.js';
import { History, JobScreen, Overview, ReportScreen } from './pages/jobs.js';
import { Contracts, Quotations, QuotationScreen } from './pages/quotations.js';
import { Requests } from './pages/requests.js';
import { Button } from './ui.js';

type Gate = 'noLink' | 'refused' | 'ended' | 'signedOut' | 'failed';
type State = { status: 'opening' } | { status: 'open'; me: PortalMe } | { status: Gate };

/** `start` is the one attempt to open the portal, made before the first render. */
export function App({ start }: { start: Promise<PortalMe> }) {
  const [state, setState] = useState<State>({ status: 'opening' });
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1 } } }));

  useEffect(() => {
    let live = true;
    start.then(
      (me) => live && setState({ status: 'open', me }),
      (error: unknown) => {
        if (!live) return;
        if (!(error instanceof ApiFailure)) setState({ status: 'failed' });
        else if (error.code === 'PORTAL_LINK_INVALID') setState({ status: 'refused' });
        else setState({ status: error.status === 401 ? 'noLink' : 'failed' });
      },
    );
    return () => void (live = false);
  }, [start]);

  // Only an open portal can end. Nothing seen in it is kept.
  useEffect(() => onSessionEnded(() => {
    setState((current) => (current.status === 'open' ? { status: 'ended' } : current));
    client.clear();
  }), [client]);

  async function signOut() {
    try {
      await api('DELETE', '/session');
    } finally {
      setState({ status: 'signedOut' });
      client.clear();
    }
  }

  return (
    <PortalProvider me={state.status === 'open' ? state.me : null}>
      <QueryClientProvider client={client}>
        {state.status === 'open' ? (
          <BrowserRouter basename="/portal">
            <Shell onSignOut={() => void signOut()} />
          </BrowserRouter>
        ) : <Closed status={state.status} />}
      </QueryClientProvider>
    </PortalProvider>
  );
}

function LanguageButton() {
  const { t, language, setLanguage } = usePortal();
  const other = language === 'en' ? 'ar' : 'en';
  return <Button variant="secondary" lang={other} onClick={() => setLanguage(other)}>{t('app.language')}</Button>;
}

function ThemeButton() {
  const { t } = usePortal();
  const { theme, toggle } = useTheme();
  const label = t(theme === 'dark' ? 'theme.toLight' : 'theme.toDark');
  return (
    <Button variant="secondary" className="icon-only" aria-label={label} title={label} onClick={toggle}>
      <icons.Icon path={theme === 'dark' ? icons.sun : icons.moon} />
    </Button>
  );
}

function Closed({ status }: { status: Gate | 'opening' }) {
  const { t } = usePortal();
  return (
    <main className="gate">
      <LanguageButton />
      {status === 'opening' ? <p role="status">{t('state.loading')}</p> : (
        <>
          <h1>{t(`gate.${status}.title`)}</h1>
          <p>{t(`gate.${status}.text`)}</p>
        </>
      )}
    </main>
  );
}

function Shell({ onSignOut }: { onSignOut: () => void }) {
  const { t, me } = usePortal();
  return (
    <>
      <a className="skip" href="#content">{t('app.skip')}</a>
      <header className="topbar">
        <strong><bdi>{me?.companyName}</bdi></strong>
        <ThemeButton />
        <LanguageButton />
        <Button variant="secondary" className="signout" onClick={onSignOut}><icons.Icon path={icons.signOut} /><span>{t('app.signOut')}</span></Button>
      </header>
      <nav className="tabs" aria-label={t('nav.main')}>
        <NavLink to="/" end><icons.Icon path={icons.home} />{t('nav.overview')}</NavLink>
        <NavLink to="/history"><icons.Icon path={icons.history} />{t('nav.history')}</NavLink>
        <NavLink to="/quotations"><icons.Icon path={icons.quote} />{t('nav.quotations')}</NavLink>
        <NavLink to="/contracts"><icons.Icon path={icons.contract} />{t('nav.contracts')}</NavLink>
        <NavLink to="/invoices"><icons.Icon path={icons.invoice} />{t('nav.invoices')}</NavLink>
        <NavLink to="/requests"><icons.Icon path={icons.inbox} />{t('nav.requests')}</NavLink>
      </nav>
      <main id="content" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/history" element={<History />} />
          <Route path="/jobs/:id" element={<JobScreen />} />
          <Route path="/jobs/:id/report" element={<ReportScreen />} />
          <Route path="/quotations" element={<Quotations />} />
          <Route path="/quotations/:id" element={<QuotationScreen />} />
          <Route path="/contracts" element={<Contracts />} />
          <Route path="/invoices" element={<Invoices />} />
          <Route path="/invoices/:id" element={<InvoiceScreen />} />
          <Route path="/requests" element={<Requests />} />
          <Route path="*" element={<p><Link to="/">{t('nav.overview')}</Link></p>} />
        </Routes>
      </main>
    </>
  );
}
