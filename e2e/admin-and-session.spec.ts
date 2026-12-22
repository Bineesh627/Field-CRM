/** Setting a company up through the screens, and what happens to sessions. */
import { expect, test } from '@playwright/test';
import { PASSWORD, ZONE } from './support/env.js';
import { createWorkspace, emailedLink, open, origin, signIn, words } from './support/world.js';

const t = words('en');

test('a new company signs up, is configured and takes on a dispatcher', async ({ page, browser }) => {
  const slug = `ui-${Date.now().toString(36)}`;
  const admin = `owner@${slug}.example`;

  await page.goto(`${origin(slug).replace(`${slug}.`, '')}/`);
  await page.getByLabel(t('signup.company'), { exact: true }).fill('Gulf Cooling');
  await page.getByLabel(t('signup.slug'), { exact: true }).fill(slug);
  await page.getByLabel(t('signup.yourName'), { exact: true }).fill('Omar Owner');
  await page.getByLabel(t('common.email'), { exact: true }).fill(admin);
  await page.getByLabel(t('auth.password'), { exact: true }).fill(PASSWORD);
  await page.getByLabel(t('settings.timezone'), { exact: true }).fill(ZONE);
  await page.getByRole('button', { name: t('signup.submit') }).click();
  await expect(page.getByRole('heading', { name: t('signup.check') })).toBeVisible();

  await page.goto(await emailedLink(admin, 'verify-signup'));
  await page.getByRole('button', { name: t('signup.finish') }).click();
  await expect(page.getByText(t('signup.ready'))).toBeVisible();

  await signIn(page, { url: origin(slug) }, admin);

  await open(page, 'en', 'nav.settings');
  await page.getByRole('link', { name: t('settings.tax') }).click();
  await page.getByLabel(t('settings.taxName'), { exact: true }).fill('VAT');
  await page.getByLabel(t('settings.rate'), { exact: true }).fill('5');
  await page.getByLabel(t('settings.default'), { exact: true }).check();
  await page.getByRole('button', { name: t('settings.addRate') }).click();
  await expect(page.getByRole('cell', { name: 'VAT', exact: true })).toBeVisible();

  await page.getByRole('link', { name: t('settings.localization') }).click();
  await page.getByLabel(t('settings.timezone'), { exact: true }).selectOption('Asia/Riyadh');
  await page.getByRole('button', { name: t('common.save'), exact: true }).click();
  await expect(page.getByText(t('state.saved'))).toBeVisible();

  await open(page, 'en', 'nav.workflows');
  await page.getByRole('link', { name: t('config.forms') }).click();
  await page.getByRole('link', { name: t('config.newForm') }).click();
  await page.getByLabel(t('common.name'), { exact: true }).fill('Visit checklist');
  await page.getByLabel(t('config.fieldLabel'), { exact: true }).fill('Work done');
  await page.getByLabel(t('config.fieldKey'), { exact: true }).fill('work_done');
  await page.getByRole('button', { name: t('common.save'), exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Visit checklist/ })).toBeVisible();

  await page.getByRole('navigation', { name: t('nav.main') }).getByRole('link', { name: t('nav.workflows') }).click();
  await page.getByRole('navigation', { name: t('nav.workflows') }).getByRole('link', { name: t('config.jobTypes') }).click();
  await page.getByRole('button', { name: t('config.newJobType') }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel(t('common.name'), { exact: true }).fill('Duct cleaning');
  await dialog.getByLabel(t('config.workflow'), { exact: true }).selectOption({ index: 1 });
  await dialog.getByLabel(t('config.form'), { exact: true }).selectOption({ label: 'Visit checklist' });
  await dialog.getByRole('button', { name: t('common.save'), exact: true }).click();
  await expect(page.getByRole('button', { name: 'Duct cleaning' })).toBeVisible();

  await open(page, 'en', 'nav.staff');
  const staff = `desk@${slug}.example`;
  await page.getByRole('button', { name: t('staff.invite') }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel(t('common.name'), { exact: true }).fill('Dina Desk');
  await dialog.getByLabel(t('common.email'), { exact: true }).fill(staff);
  await dialog.getByLabel(t('role.dispatcher'), { exact: true }).check();
  await dialog.getByRole('button', { name: t('staff.sendInvite') }).click();
  await expect(page.getByRole('cell', { name: staff })).toBeVisible();

  // The invited person accepts on their own device.
  const theirs = await browser.newContext();
  const phone = await theirs.newPage();
  await phone.goto(await emailedLink(staff, 'accept-invitation'));
  await phone.getByLabel(t('auth.newPassword'), { exact: true }).fill(PASSWORD);
  await phone.getByRole('button', { name: t('auth.setPassword') }).click();
  await expect(phone.getByText(t('auth.passwordSet'))).toBeVisible();
  await signIn(phone, { url: origin(slug) }, staff);
  await phone.goto(`${origin(slug)}/settings`);
  await expect(phone.getByRole('heading', { name: t('state.forbidden') })).toBeVisible();
  await theirs.close();

  await open(page, 'en', 'nav.audit');
  await expect(page.getByRole('cell', { name: t('action.tax_rate.created') })).toBeVisible();
});

test('a session survives a reload, and ends everywhere it should', async ({ page, context }) => {
  const workspace = await createWorkspace('session');
  const person = await workspace.invite('Sami Desk', ['dispatcher']);
  await signIn(page, workspace, person.email);

  await page.reload();
  await expect(page.getByRole('heading', { name: t('dashboard.welcome', { name: person.name }) })).toBeVisible();
  // Nothing a script can read holds a token.
  expect(await page.evaluate(() => JSON.stringify([document.cookie, { ...localStorage }, { ...sessionStorage }]))).not.toMatch(/eyJ|token/i);

  // Signing out in one tab signs out the other.
  const other = await context.newPage();
  await other.goto(`${workspace.url}/customers`);
  await expect(other.getByRole('heading', { level: 1, name: t('nav.customers') })).toBeVisible();
  await page.getByRole('button', { name: t('app.signOut') }).click();
  await expect(other.getByRole('heading', { name: t('auth.signIn') })).toBeVisible();
  await other.close();

  // A session ended by the company is noticed on the next request, and nothing stays on screen.
  await signIn(page, workspace, person.email);
  await (await workspace.as(workspace.admin.email)).post(`/api/v1/users/${person.id}/deactivate`, {});
  await page.getByRole('navigation', { name: t('nav.main') }).getByRole('link', { name: t('nav.customers') }).click();
  await expect(page.getByText(t('auth.expired'))).toBeVisible();
  await expect(page.getByRole('navigation', { name: t('nav.main') })).toHaveCount(0);
});
