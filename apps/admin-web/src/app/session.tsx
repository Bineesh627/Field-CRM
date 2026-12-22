import { DEFAULT_ROLE_LABELS, type LabelRole, type Me, type Permission } from '@core-field/shared-types';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, forgetSession, onSessionExpired, refreshSession, signIn, signOut } from '../api/client.js';
import { useI18n } from '../i18n/index.js';
import { timeOf } from '../lib/time.js';

type State =
  | { status: 'loading' }
  | { status: 'unreachable' }
  | { status: 'signedOut'; expired: boolean }
  | { status: 'signedIn'; me: Me };

interface Auth {
  state: State;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  reload: () => Promise<void>;
  retry: () => void;
}

const AuthContext = createContext<Auth | null>(null);
const CHANNEL = 'cf-session';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const queries = useQueryClient();

  /** Nothing one person loaded may be shown to the next. */
  const leave = useCallback((expired: boolean) => {
    forgetSession();
    queries.clear();
    setState({ status: 'signedOut', expired });
  }, [queries]);

  const reload = useCallback(async () => {
    setState({ status: 'signedIn', me: await api<Me>('GET', '/api/v1/me') });
  }, []);

  useEffect(() => {
    void (async () => {
      setState({ status: 'loading' });
      try {
        if (await refreshSession()) await reload();
        else setState({ status: 'signedOut', expired: false });
      } catch {
        setState({ status: 'unreachable' });
      }
    })();
  }, [reload, attempt]);

  useEffect(() => onSessionExpired(() => leave(true)), [leave]);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = () => leave(false);
    return () => channel.close();
  }, [leave]);

  const value = useMemo<Auth>(() => ({
    state,
    reload,
    retry: () => setAttempt((n) => n + 1),
    signIn: async (email, password) => {
      await signIn(email, password);
      queries.clear();
      await reload();
    },
    signOut: async () => {
      try {
        await signOut();
      } finally {
        if (typeof BroadcastChannel !== 'undefined') {
          const channel = new BroadcastChannel(CHANNEL);
          channel.postMessage('signed-out');
          channel.close();
        }
        leave(false);
      }
    },
  }), [state, reload, queries, leave]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Auth {
  const value = useContext(AuthContext);
  if (!value) throw new Error('AuthProvider is missing');
  return value;
}

/** For screens inside the signed-in shell. */
export function useSession() {
  const { state } = useAuth();
  const { language, t } = useI18n();
  if (state.status !== 'signedIn') throw new Error('No session');
  const { me } = state;
  return useMemo(() => {
    const zone = me.tenant.timezone;
    // Arabic text with Latin digits, which match the references people read out to each other.
    const locale = language === 'ar' ? 'ar-AE-u-nu-latn' : me.tenant.locale || 'en';
    const dateTime = (value: string, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat(locale, { timeZone: zone, ...options }).format(new Date(value));
    return {
      me,
      zone,
      locale,
      /** Decides what to show. The server decides what is allowed. */
      can: (permission: Permission) => me.permissions[permission] !== undefined,
      canAll: (permission: Permission) => me.permissions[permission] === 'all',
      /** A company's own name for a role wins; the standard names are translated. */
      roleName: (role: LabelRole) =>
        me.roleLabels[role] && me.roleLabels[role] !== DEFAULT_ROLE_LABELS[role]
          ? me.roleLabels[role]
          : t(`role.${role}`),
      formatDateTime: (value: string) => dateTime(value, { dateStyle: 'medium', timeStyle: 'short' }),
      formatDate: (value: string) => dateTime(value, { dateStyle: 'medium' }),
      formatTime: (value: string) => timeOf(value, zone),
      /** A calendar date with no time, such as an installation date. */
      formatDay: (day: string, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }) =>
        new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...options }).format(new Date(`${day}T00:00:00Z`)),
      formatMoney: (amount: string) =>
        new Intl.NumberFormat(locale, {
          style: 'currency',
          currency: me.tenant.currency,
          minimumFractionDigits: me.tenant.currencyDecimals,
          maximumFractionDigits: me.tenant.currencyDecimals,
        }).format(Number(amount)),
    };
  }, [me, language, t]);
}
