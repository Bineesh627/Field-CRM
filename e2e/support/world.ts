/** Real records made through the real API, so a journey can start where it is interesting. */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { type APIRequestContext, expect, type Page, request } from '@playwright/test';
import { CSRF_HEADER, IDEMPOTENCY_HEADER } from '@core-field/validation';
import { MESSAGES, type MessageKey } from '../../frontend/admin-web/src/i18n/messages.js';
import { API_PORT, MAIL_DIR, PASSWORD, WEB_PORT, ZONE } from './env.js';

export type Language = 'en' | 'ar';

/** The same words the screen shows, so a journey reads the same in both languages. */
export const words = (language: Language) =>
  (key: MessageKey, values: Record<string, string | number> = {}): string =>
    MESSAGES[key][language === 'ar' ? 1 : 0].replace(/\{(\w+)\}/g, (match, name: string) => String(values[name] ?? match));

/** The newest link of this kind emailed to an address. */
export async function emailedLink(address: string, page: 'verify-signup' | 'accept-invitation'): Promise<string> {
  let link = '';
  await expect.poll(() => {
    for (const file of readdirSync(MAIL_DIR).sort().reverse()) {
      // Undo quoted-printable, which the mailer uses for long lines.
      const mail = readFileSync(path.join(MAIL_DIR, file), 'utf8').replace(/=\r\n/g, '').replace(/=3D/g, '=');
      if (!mail.includes(address)) continue;
      const found = mail.match(new RegExp(`http://\\S+/${page}#token=[A-Za-z0-9_-]+`))?.[0];
      if (found) return (link = found);
    }
    return '';
  }, { message: `an email with a ${page} link for ${address}`, timeout: 20_000 }).not.toBe('');
  return link;
}

export const origin = (slug: string) => `http://${slug}.localhost:${WEB_PORT}`;

export interface Staff {
  id: string;
  name: string;
  email: string;
}

export interface Workspace {
  slug: string;
  url: string;
  admin: Staff;
  /** A request to the API on this workspace's host, signed in as the given person. */
  /** The administrator, signed in already. The app allows 50 sign-ins in 15 minutes from one address, for the whole run. */
  owner: Caller;
  as: (email: string) => Promise<Caller>;
  invite: (name: string, roles: string[]) => Promise<Staff>;
}

export interface Caller {
  get: <T>(path: string) => Promise<T>;
  post: <T>(path: string, data: object) => Promise<T>;
  put: <T>(path: string, data: object) => Promise<T>;
  status: (path: string) => Promise<number>;
}

async function api(): Promise<APIRequestContext> {
  return request.newContext({ baseURL: `http://127.0.0.1:${API_PORT}` });
}

export async function createWorkspace(prefix: string): Promise<Workspace> {
  const context = await api();
  const slug = `${prefix}-${randomUUID().slice(0, 8)}`;
  const email = `admin@${slug}.example`;
  const root = { Host: 'localhost', [CSRF_HEADER]: '1' };
  const host = { Host: `${slug}.localhost`, [CSRF_HEADER]: '1' };

  const signup = await context.post('/api/v1/signup', {
    headers: root,
    data: { company: `${slug} Cooling`, slug, adminName: 'Amal Admin', email, password: PASSWORD, currency: 'AED', timezone: ZONE },
  });
  expect(signup.status(), await signup.text()).toBe(202);
  const token = (await emailedLink(email, 'verify-signup')).split('#token=')[1]!;
  const verified = await context.post('/api/v1/signup/verify', { headers: root, data: { token } });
  expect(verified.status(), await verified.text()).toBe(201);

  async function as(who: string): Promise<Caller> {
    const login = await context.post('/api/v1/auth/login', { headers: host, data: { email: who, password: PASSWORD } });
    expect(login.status(), await login.text()).toBe(200);
    const { accessToken } = (await login.json()) as { accessToken: string };
    const headers = { ...host, Authorization: `Bearer ${accessToken}` };
    const write = async <T>(method: 'post' | 'put', url: string, data: object) => {
      const response = await context[method](url, { headers: { ...headers, [IDEMPOTENCY_HEADER]: randomUUID() }, data });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json() as Promise<T>;
    };
    return {
      get: async <T>(url: string) => (await context.get(url, { headers })).json() as Promise<T>,
      post: <T>(url: string, data: object) => write<T>('post', url, data),
      put: <T>(url: string, data: object) => write<T>('put', url, data),
      status: async (url) => (await context.get(url, { headers })).status(),
    };
  }

  const owner = await as(email);
  const me = await owner.get<{ user: { id: string; name: string } }>('/api/v1/me');

  async function invite(name: string, roles: string[]): Promise<Staff> {
    const address = `${name.toLowerCase().replace(/\W+/g, '.')}@${slug}.example`;
    const created = await owner.post<{ id: string }>('/api/v1/users', { name, email: address, roles });
    const invitation = (await emailedLink(address, 'accept-invitation')).split('#token=')[1]!;
    const accepted = await context.post('/api/v1/auth/invitation/accept', { headers: host, data: { token: invitation, password: PASSWORD } });
    expect(accepted.ok(), await accepted.text()).toBe(true);
    return { id: created.id, name, email: address };
  }

  return { slug, url: origin(slug), admin: { id: me.user.id, name: me.user.name, email }, owner, as, invite };
}

/** Signs in through the screen, choosing the language there as a person would. */
export async function signIn(page: Page, workspace: { url: string }, email: string, language: Language = 'en'): Promise<void> {
  const t = words(language);
  await page.goto(`${workspace.url}/login`);
  // The browser remembers the language, so switch only when it is the other one.
  await expect(page.getByRole('button', { name: /^(English|العربية)$/ })).toBeVisible();
  if ((await page.locator('html').getAttribute('lang')) !== language) {
    await page.getByRole('button', { name: /^(English|العربية)$/ }).click();
  }
  await page.getByLabel(t('common.email'), { exact: true }).fill(email);
  await page.getByLabel(t('auth.password'), { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: t('auth.signIn'), exact: true }).click();
  await expect(page.getByRole('navigation', { name: t('nav.main') })).toBeVisible();
}

/** Waits until it has happened: leaving the page at once can cancel the request. */
export async function signOut(page: Page, language: Language = 'en'): Promise<void> {
  const t = words(language);
  await page.getByRole('button', { name: t('app.signOut') }).click();
  await expect(page.getByLabel(t('auth.password'), { exact: true })).toBeVisible();
}

/** Opens a screen from the menu, which keeps the session as a person's click would. */
export async function open(page: Page, language: Language, item: MessageKey): Promise<void> {
  const t = words(language);
  await page.getByRole('navigation', { name: t('nav.main') }).getByRole('link', { name: t(item), exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: t(item), exact: true })).toBeVisible();
}

/** Nothing may push the page sideways; wide tables scroll inside their own box. */
export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, `horizontal overflow on ${page.url()}`).toBeLessThanOrEqual(1);
}
