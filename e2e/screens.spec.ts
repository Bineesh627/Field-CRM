/** Every screen opens without fault in both languages, the remaining editors save, and the customer portal works. */
import { expect, test } from '@playwright/test';
import { MESSAGES, type MessageKey } from '../frontend/customer-portal/src/messages.js';
import { sevenDaysLater } from './support/erasure.js';
import { customerWrites, sentTo } from './support/outside.js';
import { proxyHeaders } from '../frontend/proxy-headers.js';
import { type Caller, createWorkspace, expectNoSidewaysScroll, signIn, words, type Workspace } from './support/world.js';

const t = words('en');
const portal = (language: 'en' | 'ar') => (key: MessageKey, values: Record<string, string> = {}) =>
  MESSAGES[key][language === 'ar' ? 1 : 0].replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);
const p = portal('en');
const ar = portal('ar');
/** Meta's numbers are unique, and so is this workspace's. */
const NUMBER_ID = '104000000000001';
let workspace: Workspace;
/** Signed in once: the app allows 50 sign-ins in 15 minutes from one address, for the whole run. */
let admin: Caller;
let paths: string[];
let approveTax: () => Promise<void>;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  workspace = await createWorkspace('screens');
  admin = workspace.owner;
  const customer = await admin.post<{ id: string }>('/api/v1/customers', { name: 'Harbour Offices', phone: '+971500000003' });
  const lead = await admin.post<{ id: string }>('/api/v1/leads', { name: 'Palm Clinic', phone: '+971500000004' });
  const asset = await admin.post<{ id: string }>('/api/v1/assets', { customerId: customer.id, name: 'Rooftop unit' });
  const types = await admin.get<Array<{ id: string; workflowId: string; formTemplateId: string }>>('/api/v1/job-types');
  const job = await admin.post<{ id: string }>('/api/v1/jobs', { customerId: customer.id, jobTypeId: types[0]!.id, assetId: asset.id });
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const rate = await admin.post<{ id: string }>('/api/v1/tax-rates', {
    name: 'Test rate', ratePercent: '10', components: [{ name: 'Part A', ratePercent: '4' }, { name: 'Part B', ratePercent: '6' }],
  });
  approveTax = async () => {
    const { configurationId } = await admin.get<{ configurationId: string }>('/api/v1/tax-approval');
    await admin.post('/api/v1/tax-approval', { accountantName: 'Test Accountant', country: 'AE', approvedOn: day(-1), configurationId });
  };
  await approveTax();
  const line = { description: 'Compressor service', quantity: '1', unitPrice: '100', taxRateId: rate.id };
  const quotation = await admin.post<{ id: string }>('/api/v1/quotations', { customerId: customer.id, validUntil: day(10), lines: [line] });
  const invoice = await admin.post<{ id: string; version: number }>('/api/v1/invoices', { customerId: customer.id, dueOn: day(10), lines: [line] });
  await admin.post(`/api/v1/invoices/${invoice.id}/issue`, { version: invoice.version });
  const contract = await admin.post<{ id: string }>('/api/v1/contracts', {
    customerId: customer.id, jobTypeId: types[0]!.id, name: 'Yearly care', startsOn: day(-1), endsOn: day(300), visitsTotal: 4, nextVisitOn: day(3), visitIntervalDays: 90, assetIds: [asset.id],
  });
  const store = await admin.post<{ id: string }>('/api/v1/stock-locations', { kind: 'head_office', name: 'Main store' });
  const item = await admin.post<{ id: string }>('/api/v1/items', { sku: 'CAP-35', name: 'Capacitor', unit: 'piece', minQty: '5', salePrice: '45' });
  const order = await admin.post<{ id: string; lines: Array<{ id: string }> }>('/api/v1/purchase-orders', {
    supplier: 'Cool Parts', lines: [{ itemId: item.id, qty: '10', unitCost: '20' }],
  });
  await admin.post(`/api/v1/purchase-orders/${order.id}/receipts`, { locationId: store.id, lines: [{ lineId: order.lines[0]!.id, qty: '4' }] });
  await admin.post('/api/v1/sla/policies', {
    name: 'Normal jobs', priority: 'normal', responseMinutes: 240, resolutionMinutes: 1440, businessHoursOnly: false,
    rules: [{ target: 'resolution', thresholdPercent: 80, notifyRole: 'supervisor' }],
  });
  const timed = await admin.post<{ id: string }>('/api/v1/jobs', { customerId: customer.id, jobTypeId: types[0]!.id, contractId: contract.id });
  await admin.post('/api/v1/stock/reservations', { itemId: item.id, locationId: store.id, jobId: timed.id, qty: '1' });
  await admin.post('/api/v1/stock/use', { itemId: item.id, locationId: store.id, jobId: timed.id, qty: '2' });
  await admin.post('/api/v1/exports', { kind: 'invoices', from: day(-5), to: day(0) });
  const channel = await admin.post<{ id: string; version: number }>('/api/v1/whatsapp/channels', { numberId: NUMBER_ID, businessAccountId: '987654', accessToken: 'test-only-access-token-0123' });
  await admin.post(`/api/v1/whatsapp/channels/${channel.id}/verify`, { version: channel.version });
  await admin.post(`/api/v1/whatsapp/channels/${channel.id}/templates/sync`, {});
  await customerWrites(NUMBER_ID, '971500000003', 'The rooftop unit is loud');
  let conversation = '';
  await expect.poll(async () => (conversation = (await admin.get<{ items: Array<{ id: string }> }>('/api/v1/conversations')).items[0]?.id ?? '')).not.toBe('');
  paths = [
    '/messages', `/messages/${conversation}`, '/suggestions', '/settings/whatsapp', '/settings/ai',
    '/quotations', `/quotations/${quotation.id}`, '/invoices', `/invoices/${invoice.id}`, '/contracts', '/contracts?due=true', `/contracts/${contract.id}`,
    '/stock', '/stock/levels', '/stock/movements', '/stock/reservations', '/stock/orders', `/stock/orders/${order.id}`, '/stock/holds', '/stock/places',
    '/sla', '/sla/policies', '/sla/hours', `/jobs/${timed.id}`,
    '/reports/operations', '/reports/sales', '/reports/finance', '/reports/stock', '/reports/personal', '/reports/exports',
    '/', '/leads', `/leads/${lead.id}`, '/customers', `/customers/${customer.id}`, '/assets', `/assets/${asset.id}`,
    '/jobs', `/jobs/${job.id}`, '/requests', '/dispatch', '/calendar', '/calendar?view=month', '/map', '/team/leave', '/team/shifts', '/team/attendance',
    '/workflows', '/workflows/new', `/workflows/${types[0]!.workflowId}`, '/job-types', '/forms', '/forms/new',
    `/forms/${types[0]!.formTemplateId}`, '/staff', '/staff/roles', '/staff/devices', '/reviews', '/settings', '/settings/tax', '/settings/localization', '/settings/privacy', '/audit',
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
    expect((await opened).headers()['content-security-policy']).toBe(proxyHeaders('/')['Content-Security-Policy']);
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

test('a customer approves extra work from a link, with no password', async ({ page, browser }) => {
  // The same company as above: signing up another would pass the signup limit for one run.
  const customer = await admin.post<{ id: string }>('/api/v1/customers', { name: 'Marina Towers' });
  const types = await admin.get<Array<{ id: string }>>('/api/v1/job-types');
  const job = await admin.post<{ id: string }>('/api/v1/jobs', { customerId: customer.id, jobTypeId: types[0]!.id });
  await admin.post(`/api/v1/jobs/${job.id}/extra-work`, { description: 'Replace the capacitor', amount: '175.50' });

  // Staff make the link on the customer's page.
  await signIn(page, workspace, workspace.admin.email);
  await page.goto(`${workspace.url}/customers/${customer.id}`);
  await page.getByRole('button', { name: t('portal.newLink') }).click();
  const staffDialog = page.getByRole('dialog');
  await staffDialog.getByRole('button', { name: t('portal.create') }).click();
  const url = await staffDialog.getByLabel(t('portal.url')).inputValue();
  expect(url).toMatch(/\/portal\/#token=/);
  await staffDialog.getByRole('button', { name: t('common.close') }).first().click();

  // The customer: another browser, a phone, nothing but the link.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const theirs = await phone.newPage();
  const problems: string[] = [];
  theirs.on('pageerror', (error) => problems.push(error.message));
  await theirs.exposeFunction('cspViolation', (violation: string) => problems.push(violation));
  await theirs.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => {
    void (window as unknown as { cspViolation: (v: string) => void }).cspViolation(`${e.violatedDirective} blocked ${e.blockedURI}`);
  }));

  const opened = theirs.waitForResponse((response) => new URL(response.url()).pathname === '/portal/');
  await theirs.goto(url);
  expect((await opened).headers()['content-security-policy']).toBe(proxyHeaders('/portal/')['Content-Security-Policy']);
  await expect(theirs.getByRole('heading', { name: p('overview.welcome', { name: 'Marina Towers' }) })).toBeVisible();
  expect(theirs.url(), 'the token leaves the address bar').not.toContain('token');

  await theirs.getByRole('button', { name: p('extra.approve'), exact: true }).click();
  const confirm = theirs.getByRole('dialog', { name: p('extra.approveTitle') });
  await expect(confirm).toContainText('175.50');
  await confirm.getByRole('button', { name: p('extra.confirmApprove') }).click();
  await expect(confirm).toBeHidden();
  await expect(theirs.getByText(p('overview.noneWaiting'))).toBeVisible();

  const decided = await admin.get<Array<{ status: string; decidedVia: string }>>(`/api/v1/jobs/${job.id}/extra-work`);
  expect(decided).toMatchObject([{ status: 'approved', decidedVia: 'portal' }]);
  await page.goto(`${workspace.url}/jobs/${job.id}`);
  await expect(page.getByText(t('extra.byCustomer'))).toBeVisible();

  // A request goes in, and every screen fits a phone in both directions.
  await theirs.getByRole('link', { name: p('nav.requests') }).click();
  await theirs.getByLabel(p('requests.subject')).fill('Yearly service');
  await theirs.getByLabel(p('requests.description')).fill('Please book the yearly service.');
  await theirs.getByRole('button', { name: p('requests.send') }).click();
  await expect(theirs.getByText(p('requests.sent'))).toBeVisible();

  await theirs.getByRole('button', { name: p('app.language') }).click();
  await expect(theirs.locator('html')).toHaveAttribute('dir', 'rtl');
  for (const [item, title] of [
    ['nav.overview', ar('overview.welcome', { name: 'Marina Towers' })], ['nav.history', ar('history.title')],
    ['nav.quotations', ar('nav.quotations')], ['nav.contracts', ar('nav.contracts')], ['nav.invoices', ar('nav.invoices')], ['nav.requests', ar('nav.requests')],
  ] as const) {
    await theirs.getByRole('navigation').getByRole('link', { name: ar(item) }).click();
    await expect(theirs.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(theirs.getByRole('alert')).toHaveCount(0);
    await expectNoSidewaysScroll(theirs);
  }
  await theirs.goto(`${workspace.url}/portal/jobs/${job.id}`);
  await expect(theirs.getByRole('heading', { level: 1 })).toBeVisible();
  await expectNoSidewaysScroll(theirs);

  // The office sees the request, then withdraws the link: the open portal shuts.
  await page.goto(`${workspace.url}/requests`);
  await expect(page.getByRole('cell', { name: 'Yearly service' })).toBeVisible();
  await page.goto(`${workspace.url}/customers/${customer.id}`);
  await page.getByRole('button', { name: t('portal.revoke') }).click();
  await expect(page.getByText(t('portal.state.revoked'))).toBeVisible();
  await theirs.reload();
  await expect(theirs.getByRole('heading', { name: ar('gate.noLink.title') })).toBeVisible();
  await theirs.goto(url);
  await expect(theirs.getByRole('heading', { name: ar('gate.refused.title') })).toBeVisible();

  expect(problems).toEqual([]);
  await phone.close();
});

test('a quotation becomes an invoice, is paid, credited and refunded, and the report agrees', async ({ page, browser }) => {
  const customer = await admin.post<{ id: string }>('/api/v1/customers', { name: 'Creek Hotel' });
  const link = await admin.post<{ url: string }>(`/api/v1/customers/${customer.id}/portal-links`, { delivery: 'copy' });
  await signIn(page, workspace, workspace.admin.email);
  const dialog = page.getByRole('dialog');
  const facts = (name: string) => page.getByRole('region', { name }).or(page.locator('section').filter({ has: page.getByRole('heading', { name }) })).first();

  // The office writes the offer.
  await page.goto(`${workspace.url}/customers/${customer.id}`);
  await page.getByRole('button', { name: t('quotation.new') }).click();
  await dialog.getByLabel(t('common.description')).fill('Chiller repair');
  await dialog.getByLabel(t('doc.quantity')).fill('3');
  await dialog.getByLabel(t('doc.unitPrice')).fill('100');
  await dialog.getByLabel(t('doc.tax')).selectOption({ label: 'Test rate (10%)' });
  await dialog.getByLabel(t('quotation.validUntil')).fill(new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10));
  await dialog.getByRole('button', { name: t('doc.saveDraft') }).click();
  await expect(page.locator('dl.totals')).toContainText('330.00');
  await expect(page.locator('dl.totals')).toContainText('Part B');
  await page.getByRole('button', { name: t('quotation.send') }).click();
  await expect(page.getByRole('button', { name: t('quotation.revise') })).toBeVisible();

  // The customer reads and accepts it on a phone.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const theirs = await phone.newPage();
  await theirs.goto(link.url);
  await theirs.getByRole('link', { name: /^Quotation \d+$/ }).click();
  await expect(theirs.locator('dl.totals')).toContainText('330.00');
  await expectNoSidewaysScroll(theirs);
  await theirs.getByRole('button', { name: p('extra.approve'), exact: true }).click();
  await theirs.getByRole('dialog').getByRole('button', { name: p('extra.confirmApprove') }).click();
  await expect(theirs.getByText(p('quotationStatus.approved'))).toBeVisible();

  // It is billed as approved, given a due date, issued and paid. More than is owed is refused.
  await page.reload();
  await page.getByRole('button', { name: t('quotation.makeInvoice') }).click();
  await expect(page).toHaveURL(/\/invoices\//);
  await expect(page.locator('dl.totals')).toContainText('330.00');
  await page.getByRole('button', { name: t('common.edit'), exact: true }).click();
  await dialog.getByLabel(t('invoice.dueOn')).fill(new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10));
  await dialog.getByRole('button', { name: t('doc.saveDraft') }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('dl.totals')).toContainText('330.00');
  await page.getByRole('button', { name: t('invoice.issue') }).click();
  await dialog.getByRole('button', { name: t('invoice.issue') }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: t('invoice.pay') }).click();
  await dialog.getByLabel(t('job.amount')).fill('400');
  await dialog.getByRole('button', { name: t('invoice.recordPayment') }).click();
  await expect(dialog.getByRole('alert')).toContainText('more than is still owed');
  await dialog.getByLabel(t('job.amount')).fill('330');
  await dialog.getByRole('button', { name: t('invoice.recordPayment') }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(t('invoiceState.paid')).first()).toBeVisible();

  // One of three is taken back, so the customer is owed 110, which is refunded.
  await page.getByRole('button', { name: t('invoice.credit'), exact: true }).click();
  await dialog.getByLabel(/Chiller repair/).fill('1');
  await dialog.getByLabel(t('common.reason')).fill('One unit was not needed');
  await dialog.getByRole('button', { name: t('invoice.issueCredit') }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(t('invoice.owesCustomer'))).toBeVisible();
  await page.getByRole('button', { name: t('invoice.refund') }).click();
  await dialog.getByLabel(t('job.amount')).fill('110');
  await dialog.getByLabel(t('common.reason')).fill('Credit note');
  await dialog.getByRole('button', { name: t('invoice.recordRefund') }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(t('invoice.owesCustomer'))).toHaveCount(0);
  await expect(facts(t('invoice.creditNotes'))).toContainText('110.00');

  await theirs.getByRole('link', { name: p('nav.invoices') }).click();
  await theirs.getByRole('link', { name: /^Invoice \d+$/ }).click();
  await expect(theirs.getByRole('region', { name: p('invoice.creditNotes') })).toContainText('110.00');
  await expect(theirs.getByRole('region', { name: p('invoice.refunds') })).toContainText('110.00');
  await expectNoSidewaysScroll(theirs);
  await phone.close();

  await page.goto(`${workspace.url}/reports/finance`);
  await expect(page.getByText(t('report.balanced'), { exact: true })).toBeVisible();
  await page.goto(`${workspace.url}/reports/stock`);
  await expect(page.getByText(t('report.balanced'), { exact: true })).toBeVisible();

  // A due visit becomes a job with one click, and then is no longer due.
  await page.goto(`${workspace.url}/contracts`);
  await page.getByRole('link', { name: /Yearly care/ }).click();
  await page.getByRole('button', { name: new RegExp(t('contract.createVisit')) }).click();
  await expect(page).toHaveURL(/\/jobs\//);
});

test('a WhatsApp message is answered, and an AI draft goes out only once somebody accepts it', async ({ page }) => {
  const phone = '971500000008';
  const customer = await admin.post<{ id: string }>('/api/v1/customers', { name: 'Desert Rose Cafe', phone: `+${phone}` });
  await customerWrites(NUMBER_ID, phone, 'Our unit is warm again');
  await signIn(page, workspace, workspace.admin.email);
  const dialog = page.getByRole('dialog');

  // It turns up by itself, already linked to the customer, and is answered.
  await page.goto(`${workspace.url}/messages?waiting=true`);
  await page.getByRole('link', { name: /Desert Rose Cafe/ }).click({ timeout: 30_000 });
  await expect(page.getByText('Our unit is warm again')).toBeVisible();
  await page.getByLabel(t('messages.text')).fill('Sorry to hear that. We will call you.');
  await page.getByRole('button', { name: t('messages.send'), exact: true }).click();
  await expect.poll(() => sentTo(phone), { timeout: 20_000 }).toEqual(['Sorry to hear that. We will call you.']);
  await expect(page.getByRole('list', { name: t('messages.conversation') }).getByText(t('messageStatus.sent'))).toBeVisible({ timeout: 20_000 });

  // AI is off until an administrator agrees.
  await page.goto(`${workspace.url}/customers/${customer.id}`);
  await expect(page.getByText(t('ai.off'))).toBeVisible();
  await page.goto(`${workspace.url}/settings/ai`);
  await page.getByLabel(t('ai.enable')).check();
  await page.getByRole('button', { name: t('common.save') }).click();
  await expect(page.getByText(t('state.saved'))).toBeVisible();

  await page.goto(`${workspace.url}/customers/${customer.id}`);
  await page.getByRole('button', { name: t('askFor.message_draft') }).click();
  await dialog.getByRole('button', { name: t('ai.ask') }).click();
  const draft = page.locator('.suggestion');
  await expect(draft).toContainText('Dear Desert Rose Cafe, is the air conditioning cooling well again?', { timeout: 30_000 });
  await expect(draft).toContainText('80%');
  await expect(draft).toContainText('claude-test');
  // Proposed, and nothing more.
  await page.waitForTimeout(6_000);
  expect(await sentTo(phone)).toHaveLength(1);

  await draft.getByRole('button', { name: t('ai.accept') }).click();
  await dialog.getByLabel(t('messages.text')).fill('Dear Desert Rose Cafe, is it cooler now?');
  await dialog.getByRole('button', { name: t('ai.confirmAccept') }).click();
  await expect(draft).toContainText(t('suggestionStatus.accepted'));
  await expect.poll(async () => (await sentTo(phone)).at(-1), { timeout: 20_000 }).toBe('Dear Desert Rose Cafe, is it cooler now?');
  expect(await sentTo(phone)).toHaveLength(2);
  await page.goto(`${workspace.url}/audit`);
  await expect(page.getByRole('cell', { name: t('action.ai_suggestion.executed') }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: t('action.ai_suggestion.approved') }).first()).toBeVisible();
});

test('nobody is written to first without consent, and their own choice counts at once', async ({ page, browser }) => {
  const phone = '971500000009';
  const customer = await admin.post<{ id: string }>('/api/v1/customers', { name: 'Harbour Clinic', phone: `+${phone}` });
  const link = await admin.post<{ url: string }>(`/api/v1/customers/${customer.id}/portal-links`, { delivery: 'copy' });
  await signIn(page, workspace, workspace.admin.email);
  const dialog = page.getByRole('dialog');
  const card = page.getByRole('region', { name: t('consent.title') });
  await page.goto(`${workspace.url}/customers/${customer.id}`);
  await expect(card.getByText(t('consentState.missing'))).toHaveCount(2);

  // Without consent the office is told so, and the server refuses.
  const write = async () => {
    await page.getByRole('button', { name: t('messages.write') }).click();
    await dialog.getByLabel(t('messages.template')).selectOption({ label: 'visit_reminder (en)' });
    await dialog.getByLabel(t('messages.value', { name: '1' })).fill('Harbour Clinic');
    await dialog.getByLabel(t('messages.value', { name: '2' })).fill('Monday');
  };
  await write();
  await expect(dialog.getByRole('status')).toContainText(t('consent.lacking.service'));
  await dialog.getByRole('button', { name: t('messages.send'), exact: true }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // The office records what it was told. That is not consent to marketing.
  await card.getByRole('button', { name: t('consent.record') }).click();
  await dialog.getByLabel(t('consent.source')).selectOption('phone');
  await dialog.getByRole('button', { name: t('common.save') }).click();
  await expect(dialog).toBeHidden();
  await expect(card.locator('dl').getByText(t('consentState.granted'))).toHaveCount(1);
  await expect(card.getByRole('list', { name: t('consent.history') })).toContainText(t('consentSource.phone'));
  await write();
  await expect(dialog.getByRole('status')).toHaveCount(0);
  await dialog.getByRole('button', { name: t('messages.send'), exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await sentTo(phone)).length, { timeout: 20_000 }).toBe(1);

  // The customer stops everything in the portal, on a phone and in Arabic.
  const theirPhone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const theirs = await theirPhone.newPage();
  await theirs.goto(link.url);
  await theirs.getByRole('button', { name: p('app.language') }).click();
  const choice = theirs.getByRole('region', { name: ar('whatsapp.title') });
  await expect(choice.getByText(ar('whatsapp.on'), { exact: true })).toHaveCount(1);
  await expectNoSidewaysScroll(theirs);
  await choice.getByRole('button', { name: ar('whatsapp.stop.service') }).click();
  await expect(choice.getByText(ar('whatsapp.on'), { exact: true })).toHaveCount(0);
  await theirPhone.close();

  await page.reload();
  await expect(card.locator('dl').getByText(t('consentState.withdrawn'))).toHaveCount(2);
  await expect(card.getByRole('list', { name: t('consent.history') })).toContainText(t('consentSource.portal'));
});

test('no invoice with tax is issued until an administrator records an accountant’s approval', async ({ page }) => {
  const customer = await admin.post<{ id: string }>('/api/v1/customers', { name: 'Marina Gym' });
  const rates = await admin.get<Array<{ id: string; name: string }>>('/api/v1/tax-rates/active');
  await admin.post('/api/v1/tax-approval/withdraw', {});
  const soon = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
  const draft = await admin.post<{ id: string }>('/api/v1/invoices', {
    customerId: customer.id, dueOn: soon, lines: [{ description: 'Repair', quantity: '1', unitPrice: '200', taxRateId: rates[0]!.id }],
  });
  await signIn(page, workspace, workspace.admin.email);
  const dialog = page.getByRole('dialog');
  await page.goto(`${workspace.url}/invoices/${draft.id}`);
  await expect(page.getByRole('status').filter({ hasText: t('taxLock.draft') })).toBeVisible();
  await page.getByRole('button', { name: t('invoice.issue') }).click();
  await dialog.getByRole('button', { name: t('invoice.issue') }).click();
  await expect(dialog.getByRole('alert')).toContainText('approval of the tax settings');
  await dialog.getByRole('button', { name: t('common.cancel') }).click();

  await page.getByRole('link', { name: t('taxLock.goThere') }).click();
  const card = page.getByRole('region', { name: t('taxLock.title') });
  await expect(card).toContainText(t('taxLock.state.withdrawn'));
  await expect(card).toContainText(t('taxLock.notChecked'));
  await card.getByRole('button', { name: t('taxLock.record') }).click();
  await expect(dialog).toContainText('Test rate 10% (Part A 4%, Part B 6%)');
  await dialog.getByLabel(t('taxLock.accountant'), { exact: true }).fill('Layla Accountant');
  await dialog.getByLabel(t('taxLock.country')).selectOption({ label: 'India' });
  await dialog.getByLabel(t('taxLock.approvedOn')).fill(new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
  // Without the confirmation the browser does not send the form.
  await dialog.getByRole('button', { name: t('taxLock.save') }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(t('taxLock.sure')).check();
  await dialog.getByRole('button', { name: t('taxLock.save') }).click();
  await expect(dialog).toBeHidden();
  await expect(card).toContainText(t('taxLock.state.open'));
  await expect(card).toContainText('Layla Accountant');

  await page.goto(`${workspace.url}/invoices/${draft.id}`);
  await page.getByRole('button', { name: t('invoice.issue') }).click();
  await dialog.getByRole('button', { name: t('invoice.issue') }).click();
  await expect(page.getByRole('heading', { level: 1, name: /\d/ })).toBeVisible();

  // Changing a rate on the same screen locks it again at once.
  await page.goto(`${workspace.url}/settings/tax`);
  await page.getByLabel(t('settings.taxName'), { exact: true }).fill('Another');
  await page.getByLabel(t('settings.rate'), { exact: true }).fill('3');
  await page.getByRole('button', { name: t('settings.addRate') }).click();
  await expect(card).toContainText(t('taxLock.state.changed'));
  await approveTax();
});

test('a customer is put on hold, then erased after the waiting time, and the company sets how long texts are kept', async ({ page }) => {
  const customer = await admin.post<{ id: string }>('/api/v1/customers', { name: 'Yusuf Departing', phone: '+971500000077', notes: 'Gate code 4711' });
  const types = await admin.get<Array<{ id: string; workflowId: string }>>('/api/v1/job-types');
  const job = await admin.post<{ id: string; version: number }>('/api/v1/jobs', { customerId: customer.id, jobTypeId: types[0]!.id });
  await signIn(page, workspace, workspace.admin.email);
  const open = () => page.goto(`${workspace.url}/customers/${customer.id}`);
  const card = page.getByRole('region', { name: t('erasure.title') });
  const dialog = page.getByRole('dialog');

  await open();
  await expect(card).toContainText('Open jobs: 1');
  await expect(card.getByRole('button', { name: t('erasure.start') })).toBeDisabled();
  const { statuses } = await admin.get<{ statuses: Array<{ id: string; category: string }> }>(`/api/v1/workflows/${types[0]!.workflowId}`);
  await admin.post(`/api/v1/jobs/${job.id}/transitions`, { version: job.version, toStatusId: statuses.find((s) => s.category === 'cancelled')!.id, reason: 'Moving away' });

  await open();
  await card.getByRole('button', { name: t('erasure.hold') }).click();
  await dialog.getByLabel(t('common.reason')).fill('A dispute about the last visit');
  await dialog.getByRole('button', { name: t('erasure.hold') }).click();
  await expect(card).toContainText('A dispute about the last visit');
  await expect(card.getByRole('button', { name: t('erasure.start') })).toHaveCount(0);
  await card.getByRole('button', { name: t('erasure.lift') }).click();

  const request = async () => {
    await card.getByRole('button', { name: t('erasure.start') }).click();
    await expect(dialog).toContainText(t('erasure.outOfReach.backups'));
    await expect(dialog).toContainText(t('erasure.buyerKept'));
    await dialog.getByLabel(t('erasure.sure')).check();
    await dialog.getByRole('button', { name: t('erasure.request') }).click();
    await expect(card.getByRole('status')).toContainText('Requested by');
  };
  await request();
  await card.getByRole('button', { name: t('erasure.cancel') }).click();
  await expect(card.getByRole('status')).toHaveCount(0);
  await request();

  await sevenDaysLater(customer.id);
  await expect(async () => {
    await open();
    await expect(card).toContainText(t('erasure.filesLeft'), { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.locator('main')).not.toContainText(/Yusuf|0077|4711/);
  await expect(page.getByRole('button', { name: t('messages.write') })).toHaveCount(0);
  await expect(page.getByRole('button', { name: t('common.restore') })).toHaveCount(0);
  await expectNoSidewaysScroll(page);

  await page.goto(`${workspace.url}/settings/privacy`);
  await expect(page.getByRole('region', { name: t('erasure.list') }).getByRole('listitem').first()).toContainText(t('erasure.nameless'));
  await page.getByLabel(t('settings.retention')).fill('6');
  await page.getByRole('button', { name: t('common.save') }).click();
  await expect(page.getByRole('status').filter({ hasText: t('state.saved') })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel(t('settings.retention'))).toHaveValue('6');
});
