import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ApiFailure } from './api/client.js';
import { AuthProvider, useAuth } from './app/session.js';
import { Shell } from './app/shell.js';
import { ForgotPassword, Login, SetPassword, Signup, VerifySignup } from './features/auth.js';
import { I18nProvider, useI18n } from './i18n/index.js';
import { Button, Loading } from './ui/index.js';

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        // An answer from the server is final; only a lost connection is worth repeating.
        retry: (count, error) => !(error instanceof ApiFailure && error.status < 500) && count < 2,
      },
    },
    mutationCache: new MutationCache(),
  });
}

function TenantApp() {
  const { state, retry } = useAuth();
  const { t } = useI18n();
  const location = useLocation();

  if (state.status === 'loading') return <main className="auth"><Loading /></main>;
  const signedIn = state.status === 'signedIn';
  // Only a path inside this app: never somewhere a link could choose.
  const from = (location.state as { from?: string } | null)?.from;
  return (
    <Routes>
      <Route path="/accept-invitation" element={<SetPassword purpose="invitation/accept" />} />
      <Route path="/reset-password" element={<SetPassword purpose="password/reset" />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route
        path="/login"
        element={
          signedIn ? <Navigate to={from?.startsWith('/') && !from.startsWith('//') ? from : '/'} replace />
          : <Login expired={state.status === 'signedOut' && state.expired} />
        }
      />
      <Route
        path="*"
        element={
          signedIn ? <Shell />
          : state.status === 'unreachable' ? (
            <main className="auth">
              <p className="alert error" role="alert">{t('auth.unreachable')}</p>
              <Button onClick={retry}>{t('state.retry')}</Button>
            </main>
          ) : <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
        }
      />
    </Routes>
  );
}

export function App({ tenant }: { tenant: string | null }) {
  const [queries] = useState(createQueryClient);
  return (
    <I18nProvider>
      <QueryClientProvider client={queries}>
        {tenant ? (
          <AuthProvider><TenantApp /></AuthProvider>
        ) : (
          <Routes>
            <Route path="/verify-signup" element={<VerifySignup />} />
            <Route path="*" element={<Signup />} />
          </Routes>
        )}
      </QueryClientProvider>
    </I18nProvider>
  );
}
