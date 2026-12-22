/** Every screen opens without fault in both languages, and the remaining editors save. */
import { expect, test } from '@playwright/test';
import { proxyHeaders } from './support/proxy-headers.js';
import { createWorkspace, expectNoSidewaysScroll, signIn, words, type Workspace } from './support/world.js';

const t = words('en');
let workspace: Workspace;
let paths: string[];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  workspace = await createWorkspace('screens');
  const admin = await workspace.as(workspace.admin.email);
  const customer = await admin.post<{ id: string }>('/api/v1/customers', { name: 'Harbour Offices', phone: '+971500000003' });
  const lead = await admin.post<{ id: string }>('/api/v1/leads', { name: 'Palm Clinic', phone: '+971500000004' });
  const asset = await admin.post<{ id: string }>('/api/v1/assets', { customerId: customer.id, name: 'Rooftop unit' });
  const types = await admin.get<Array<{ id: string; workflowId: string; formTemplateId: string }>>('/api/v1/job-types');
  const job = await admin.post<{ id: string }>('/api/v1/jobs', { customerId: customer.id, jobTypeId: types[0]!.id, assetId: asset.id });
  paths = [
    '/', '/leads', `/leads/${lead.id}`, '/customers', `/customers/${customer.id}`, '/assets', `/assets/${asset.id}`,
    '/jobs', `/jobs/${job.id}`, '/dispatch', '/calendar', '/calendar?view=month', '/map', '/team/leave', '/team/shifts', '/team/attendance',
    '/workflows', '/workflows/new', `/workflows/${types[0]!.workflowId}`, '/job-types', '/forms', '/forms/new',
    `/forms/${types[0]!.formTemplateId}`, '/staff', '/staff/roles', '/settings', '/settings/tax', '/settings/localization', '/audit',
  ];
});

for (const language of ['en', 'ar'] as const) {
  test(`every screen renders on desktop and tablet (${language})`, async ({ page }) => {
    const words_ = words(language);
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(`${page.url()}: ${error.message}`));
    page.on('response', (response) => {
      // Asking for a session before signing in is answered 401, which is expected.
      if (response.status() >= 400 && response.url().includes('/api/') && !response.url().endsWith('/auth/refresh')) problems.push(`${response.status()} ${response.url()}`);
    });
    // The browser reports here whatever the proxy's Content-Security-Policy stops.
    await page.exposeFunction('cspViolation', (violation: string) => problems.push(violation));
    await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => {
      void (window as unknown as { cspViolation: (v: string) => void })
        .cspViolation(`${e.violatedDirective} blocked ${e.blockedURI} on ${location.pathname}`);
    }));
    const opened = page.waitForResponse((response) => response.url() === `${workspace.url}/login`);
    await signIn(page, workspace, workspace.admin.email, language);
    expect((await opened).headers()['content-security-policy']).toBe(proxyHeaders()['Content-Security-Policy']);
    for (const viewport of [{ width: 1366, height: 900 }, { width: 820, height: 1180 }]) {
      await page.setViewportSize(viewport);
      for (const path of paths) {
        await page.goto(`${workspace.url}${path}`);
        await expect(page.locator('main h1'), path).toBeVisible();
        await expect(page.getByRole('status').filter({ hasText: words_('state.loading') }), path).toHaveCount(0);
        await expect(page.getByRole('alert'), path).toHaveCount(0);
        await expect(page.getByRole('heading', { name: words_('state.crashed') }), path).toHaveCount(0);
        await expectNoSidewaysScroll(page);
      }
    }
    expect(problems).toEqual([]);
  });
}

test('equipment, contacts, workflow and role names can be changed', async ({ page }) => {
  await signIn(page, workspace, workspace.admin.email);
  const save = () => page.getByRole('dialog').getByRole('button', { name: t('common.save'), exact: true }).click();

  await page.goto(`${workspace.url}/customers`);
  await page.getByRole('link', { name: 'Harbour Offices' }).click();
  await page.getByRole('button', { name: t('customer.addContact') }).click();
  await page.getByRole('dialog').getByLabel(t('common.name'), { exact: true }).fill('Huda Site');
  await save();
  await expect(page.getByText('Huda Site')).toBeVisible();
  await page.getByRole('button', { name: t('customer.addLocation') }).click();
  await page.getByRole('dialog').getByLabel(t('customer.label'), { exact: true }).fill('Plant room');
  await page.getByRole('dialog').getByLabel(t('common.address'), { exact: true }).fill('Level 3');
  await save();
  await expect(page.getByText('Plant room')).toBeVisible();

  await page.getByRole('link', { name: t('asset.new') }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(t('common.name'), { exact: true }).fill('Lobby split unit');
  await dialog.getByRole('button', { name: t('common.add'), exact: true }).click();
  await dialog.getByLabel(t('asset.attribute'), { exact: true }).fill('tonnage');
  await dialog.getByLabel(t('asset.value'), { exact: true }).fill('2');
  await dialog.getByRole('button', { name: t('common.create'), exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Lobby split unit/ })).toBeVisible();
  await expect(page.getByText('tonnage')).toBeVisible();
  await page.getByRole('button', { name: t('common.archive'), exact: true }).click();
  await expect(page.getByRole('button', { name: t('common.restore') })).toBeVisible();

  await page.goto(`${workspace.url}/workflows/new`);
  await page.getByLabel(t('common.name'), { exact: true }).fill('Short visit');
  const labels = page.getByLabel(t('config.statusLabel'), { exact: true });
  for (const [index, label] of ['Booked', 'Working', 'Finished', 'Dropped'].entries()) await labels.nth(index).fill(label);
  await page.getByRole('button', { name: t('common.save'), exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Short visit' })).toBeVisible();

  await page.goto(`${workspace.url}/staff/roles`);
  const role = page.getByLabel(t('role.dispatcher'), { exact: true });
  await role.fill('Coordinator');
  await page.locator('form').filter({ has: role }).getByRole('button', { name: t('common.save') }).click();
  await expect(page.getByRole('columnheader', { name: 'Coordinator' })).toBeVisible();
});
