import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@core-field/validation';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, signIn } from '../api.js';
import { BASE_DOMAIN } from '../tenant.js';
import { ActionForm, Field } from '../ui.js';

/** Email links carry the token in the fragment. Read it once, then clear the address bar. */
function useFragmentToken(): string {
  const token = useRef<string | null>(null);
  if (token.current === null) {
    token.current = new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '';
    if (token.current) window.history.replaceState(null, '', window.location.pathname);
  }
  return token.current;
}

const passwordProps = {
  type: 'password',
  minLength: PASSWORD_MIN_LENGTH,
  maxLength: PASSWORD_MAX_LENGTH,
  required: true,
  autoComplete: 'new-password',
} as const;

export function Signup() {
  const [form, setForm] = useState({
    company: '',
    slug: '',
    adminName: '',
    email: '',
    password: '',
    currency: 'AED',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  const [sent, setSent] = useState(false);
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm({ ...form, [key]: event.target.value });

  if (sent) {
    return (
      <main className="card">
        <h1>Check your email</h1>
        <p>Open the link we sent to {form.email} to finish creating your workspace.</p>
      </main>
    );
  }
  return (
    <main className="card">
      <h1>Create your workspace</h1>
      <ActionForm
        submit="Sign up"
        onSubmit={async () => {
          await api('POST', '/api/v1/signup', { body: form });
          setSent(true);
        }}
      >
        <Field label="Company name" value={form.company} onChange={set('company')} required maxLength={200} />
        <Field label="Workspace address" value={form.slug} onChange={set('slug')} required minLength={3} maxLength={63} />
        <p className="hint">
          {form.slug || 'your-company'}.{BASE_DOMAIN}
        </p>
        <Field label="Your name" value={form.adminName} onChange={set('adminName')} required maxLength={200} />
        <Field label="Email" type="email" value={form.email} onChange={set('email')} required />
        <Field label="Password" value={form.password} onChange={set('password')} {...passwordProps} />
        <label className="field">
          <span>Currency</span>
          <select value={form.currency} onChange={set('currency')}>
            {Intl.supportedValuesOf('currency').map((code) => (
              <option key={code}>{code}</option>
            ))}
          </select>
        </label>
        <Field label="Time zone" value={form.timezone} onChange={set('timezone')} required />
      </ActionForm>
    </main>
  );
}

export function VerifySignup() {
  const token = useFragmentToken();
  const [loginUrl, setLoginUrl] = useState<string | null>(null);
  return (
    <main className="card">
      <h1>Confirm your workspace</h1>
      {loginUrl ? (
        <p>
          Your workspace is ready. <a href={loginUrl}>Sign in</a>
        </p>
      ) : (
        <ActionForm
          submit="Create workspace"
          onSubmit={async () => {
            const result = await api<{ loginUrl: string }>('POST', '/api/v1/signup/verify', { body: { token } });
            setLoginUrl(result.loginUrl);
          }}
        >
          <p>Press the button to finish.</p>
        </ActionForm>
      )}
    </main>
  );
}

export function Login({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  return (
    <main className="card">
      <h1>Sign in</h1>
      <ActionForm
        submit="Sign in"
        onSubmit={async () => {
          await signIn(email, password);
          await onSignedIn();
        }}
      >
        <Field label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" />
        <Field label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
      </ActionForm>
      <p>
        <Link to="/forgot-password">Forgot your password?</Link>
      </p>
    </main>
  );
}

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  return (
    <main className="card">
      <h1>Reset your password</h1>
      <ActionForm
        submit="Send link"
        onSubmit={async () => {
          const result = await api<{ message: string }>('POST', '/api/v1/auth/password/forgot', { body: { email } });
          setMessage(result.message);
        }}
      >
        <Field label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      </ActionForm>
      {message && <p role="status">{message}</p>}
      <p>
        <Link to="/login">Back to sign in</Link>
      </p>
    </main>
  );
}

export function SetPassword({ title, endpoint }: { title: string; endpoint: string }) {
  const token = useFragmentToken();
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  return (
    <main className="card">
      <h1>{title}</h1>
      {done ? (
        <p>
          Your password is set. <Link to="/login">Sign in</Link>
        </p>
      ) : (
        <ActionForm
          submit="Set password"
          onSubmit={async () => {
            await api('POST', endpoint, { body: { token, password } });
            setDone(true);
          }}
        >
          <Field label="New password" value={password} onChange={(e) => setPassword(e.target.value)} {...passwordProps} />
          <p className="hint">At least {PASSWORD_MIN_LENGTH} characters.</p>
        </ActionForm>
      )}
    </main>
  );
}
