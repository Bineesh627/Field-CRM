/**
 * A technician's day with the installed app: a job opened online, done without a connection,
 * the app closed and opened again, and everything arriving exactly once afterwards.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Attachment, FormResponse, Job, JobEvent, Page as PageOf, Reading, Survey } from '@core-field/shared-types';
import { type BrowserContext, chromium, expect, type Page, test } from '@playwright/test';
import { MESSAGES, type MessageKey } from '../apps/field-pwa/src/messages.js';
import { filmOfCode } from './support/camera.js';
import { Line } from './support/line.js';
import { proxyHeaders } from './support/proxy-headers.js';
import { PASSWORD } from './support/env.js';
import {
  type Caller, createWorkspace, expectNoSidewaysScroll, signIn as signInToOffice, type Staff, words, type Workspace,
} from './support/world.js';

const say = (language: 'en' | 'ar') => (key: MessageKey, values: Record<string, string | number> = {}) =>
  MESSAGES[key][language === 'ar' ? 1 : 0].replace(/\{(\w+)\}/g, (match, name: string) => String(values[name] ?? match));
const t = say('en');
const office = words('en');
const picture = (name: string) => path.resolve('apps/field-pwa/public', name);

let workspace: Workspace;
let admin: Caller;
let worker: Staff;
let customerId: string;
let assetId: string;
let assetCode: string;
let jobTypeId: string;
let profile: string;
let context: BrowserContext;
let problems: string[];
let line: Line;

/** The phone's browser. The same folder again is the same phone after the app was closed. */
async function openPhone(offline = false, args: string[] = []): Promise<Page> {
  context = await chromium.launchPersistentContext(profile, {
    ...(process.env['CI'] ? {} : { channel: 'msedge' }),
    viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, offline, locale: 'en-GB',
    args: [line.browserArgument, ...args],
  });
  await context.exposeFunction('cspViolation', (violation: string) => problems.push(violation));
  await context.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => {
    void (window as unknown as { cspViolation: (v: string) => void }).cspViolation(`${e.violatedDirective} blocked ${e.blockedURI}`);
  }));
  const page = context.pages()[0] ?? await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  return page;
}

async function signIn(page: Page): Promise<void> {
  await page.goto(`${workspace.url}/field/`);
  await page.getByLabel(t('login.email')).fill(worker.email);
  await page.getByLabel(t('login.password')).fill(PASSWORD);
  await page.getByRole('button', { name: t('login.submit') }).click();
  await expect(page.getByRole('heading', { level: 1, name: t('jobs.title') })).toBeVisible();
  // From here on the app itself is stored on the phone.
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
}

async function assignedJob(description: string): Promise<Job> {
  const start = Math.floor(Date.now() / 60_000) * 60_000 + jobs++ * 7_200_000;
  const job = await admin.post<Job>('/api/v1/jobs', {
    customerId, jobTypeId, assetId, description,
    startsAt: new Date(start).toISOString(), endsAt: new Date(start + 3_600_000).toISOString(),
  });
  return admin.post<Job>(`/api/v1/jobs/${job.id}/assign`, { version: job.version, userId: worker.id });
}
let jobs = 0;

const card = (page: Page, key: MessageKey) => page.getByRole('region', { name: t(key), exact: true });
const openJob = (page: Page, job: Job) => page.getByRole('link', { name: t('jobs.number', { number: job.number }) }).click();
const step = (page: Page, status: string) => page.getByRole('button', { name: t('job.moveTo', { status }) }).click();

async function sign(page: Page): Promise<void> {
  await page.getByRole('button', { name: t('sign.open') }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(t('sign.name')).fill('Huda Customer');
  const pad = dialog.getByRole('img', { name: t('sign.pad') });
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + 90, { steps: 5 });
  await page.mouse.move(box.x + 220, box.y + 50, { steps: 5 });
  await page.mouse.up();
  await dialog.getByRole('button', { name: t('sign.save') }).click();
  await expect(dialog).toBeHidden();
}

test.beforeAll(async () => {
  workspace = await createWorkspace('field');
  worker = await workspace.invite('Faisal Tech', ['field_worker']);
  admin = await workspace.as(workspace.admin.email);
  customerId = (await admin.post<{ id: string }>('/api/v1/customers', { name: 'Harbour Offices', phone: '+971500000003' })).id;
  const asset = await admin.post<{ id: string; code: string }>('/api/v1/assets', { customerId, name: 'Rooftop unit' });
  assetId = asset.id;
  assetCode = asset.code;
  jobTypeId = (await admin.get<Array<{ id: string }>>('/api/v1/job-types'))[0]!.id;
});

test.beforeEach(async () => {
  line = await new Line().start();
  profile = mkdtempSync(path.join(tmpdir(), 'cf-phone-'));
  problems = [];
});

test.afterEach(async () => {
  await context.close();
  await line.stop();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  expect(problems).toEqual([]);
});

test('a job done offline survives closing the app and arrives exactly once', async () => {
  const job = await assignedJob('Service the rooftop unit');
  const url = `/api/v1/jobs/${job.id}`;

  // 1. Open an assigned job online.
  let page = await openPhone();
  await signIn(page);
  expect((await context.request.get(`${workspace.url}/field/`)).headers()['content-security-policy'])
    .toBe(proxyHeaders('/field/')['Content-Security-Policy']);
  await openJob(page, job);
  await expect(page.getByText('Harbour Offices')).toBeVisible();

  // 2. Disconnect the network.
  await line.cut(context);
  await expect(page.getByText(t('net.offline'))).toBeVisible();

  // 3 and 4. Go through the job with readings, photos and a signature.
  for (const status of ['Accepted', 'On the Way', 'On Site', 'Working']) await step(page, status);
  await card(page, 'asset.title').getByRole('button', { name: t('asset.check') }).click();
  await page.getByLabel(t('scan.manual')).fill(assetCode.toLowerCase());
  await page.getByRole('button', { name: t('scan.search') }).click();
  await expect(page.getByText(t('asset.match'))).toBeVisible();

  const finish = page.getByRole('button', { name: t('job.finish') });
  await expect(finish).toBeDisabled();
  await page.getByLabel(t('photo.addTo', { name: 'Before photo' })).setInputFiles(picture('icon-192.png'));
  await expect(page.getByRole('img', { name: 'Before photo' })).toBeVisible();
  // The same picture again is refused.
  await page.getByLabel(t('photo.addTo', { name: 'Before photo' })).setInputFiles(picture('icon-192.png'));
  await expect(page.getByText(t('error.DUPLICATE_PHOTO'))).toBeVisible();
  await page.getByLabel('Filter cleaned').check();
  await page.getByLabel('Gas pressure (PSI)').fill('118.5');
  await page.getByLabel(/^Work done/).fill('Cleaned the coil');
  const readings = card(page, 'reading.title');
  await readings.getByLabel(t('reading.name')).fill('Suction pressure');
  await readings.getByLabel(t('reading.value')).fill('68.5');
  await readings.getByLabel(t('reading.unit')).fill('psi');
  await readings.getByRole('button', { name: t('common.add') }).click();
  await expect(readings.getByText('68.5 psi')).toBeVisible();

  // 5 and 6. The app is closed in the middle, and opened again without a connection.
  await context.close();
  page = await openPhone(true);
  expect(await admin.get<Reading[]>(`${url}/readings`)).toEqual([]);
  await page.goto(`${workspace.url}/field/`);
  await page.getByRole('link', { name: t('nav.jobs'), exact: true }).click();
  await page.reload();
  await openJob(page, job);
  await expect(page.getByLabel(/^Work done/)).toHaveValue('Cleaned the coil');
  await expect(page.getByLabel('Filter cleaned')).toBeChecked();
  await expect(card(page, 'reading.title').getByText('68.5 psi')).toBeVisible();
  const before = page.getByRole('img', { name: 'Before photo' });
  await expect.poll(() => before.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

  await page.getByLabel(t('photo.addTo', { name: 'After photo' })).setInputFiles(picture('icon-512.png'));
  await expect(page.getByRole('img', { name: 'After photo' })).toBeVisible();
  await sign(page);
  const extra = card(page, 'extra.title');
  await extra.getByLabel(t('extra.description')).fill('Replace the fan belt');
  await extra.getByLabel(t('extra.amount', { currency: 'AED' })).fill('150.00');
  await extra.getByRole('button', { name: t('extra.request') }).click();
  await page.getByRole('button', { name: t('job.finish') }).click();
  await card(page, 'survey.title').getByLabel(t('survey.rating', { n: 5 })).check();
  await card(page, 'survey.title').getByRole('button', { name: t('survey.save') }).click();
  await expect(card(page, 'survey.title').getByText(t('survey.done'))).toBeVisible();

  // Finished here is not finished there, and the screen says so.
  await expect(page.getByText(t('job.completionWaiting'))).toBeVisible();
  await expect(page.getByText(t('job.unconfirmed', { status: 'Completed' }))).toBeVisible();
  await expect(page.getByText(t('job.done'))).toHaveCount(0);
  await expect(page.getByText('Completed', { exact: true })).toHaveCount(0);
  expect((await admin.get<Job>(url)).status.category).toBe('pending');
  await expectNoSidewaysScroll(page);

  // 7. Reconnect, on a line that loses the first answer to every write after the server acted.
  line.losesAnswers = true;
  await line.restore(context);

  // 8. Force repeated synchronisation, from two windows at once.
  const second = await context.newPage();
  await second.goto(`${workspace.url}/field/sync`);
  await page.getByRole('link', { name: t('nav.sync') }).click();
  await expect(async () => {
    for (const window_ of [page, second]) {
      await window_.evaluate(() => { for (let i = 0; i < 5; i++) window.dispatchEvent(new Event('online')); });
    }
    await expect(page.getByText(t('sync.allSent'))).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 60_000 });
  expect(line.lost.size).toBeGreaterThan(8);
  line.losesAnswers = false;
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: t('sync.now') }).click();
  await expect(second.getByText(t('sync.allSent'))).toBeVisible();

  // 9. Exactly once.
  await page.getByRole('link', { name: t('nav.jobs'), exact: true }).click();
  await openJob(page, job);
  await expect(page.getByText(t('job.done'))).toBeVisible();
  expect((await admin.get<Job>(url)).status.category).toBe('done');
  expect(await admin.get<Reading[]>(`${url}/readings`)).toMatchObject([{ name: 'Suction pressure', value: 68.5, unit: 'psi', recordedBy: worker.id }]);
  expect((await admin.get<{ survey: Survey }>(`${url}/survey`)).survey).toMatchObject({ rating: 5 });
  expect(await admin.get<object[]>(`${url}/extra-work`)).toHaveLength(1);
  const files = await admin.get<Attachment[]>(`${url}/attachments`);
  expect(files.map((f) => [f.kind, f.state]).sort()).toEqual([['after', 'stored'], ['before', 'stored'], ['signature', 'stored']]);
  expect((await admin.get<FormResponse>(`${url}/form-response`)).answers)
    .toEqual({ filter_cleaned: true, gas_pressure_psi: 118.5, work_done: 'Cleaned the coil' });
  const events = (await admin.get<PageOf<JobEvent>>(`${url}/events?limit=100`)).items.map((e) => e.kind);
  const count = (kind: string) => events.filter((k) => k === kind).length;
  expect({
    status: count('status_changed'), files: count('attachment_stored'), readings: count('reading_recorded'),
    survey: count('survey_recorded'), extra: count('extra_work_requested'), form: count('form_response_saved'),
  }).toEqual({ status: 5, files: 3, readings: 1, survey: 1, extra: 1, form: 1 });
});

test('changes on both sides are shown, and nothing is overwritten without a choice', async ({ page: desk }) => {
  const job = await assignedJob('Check the thermostat');
  const cancelled = await assignedJob('Replace the filter');
  const url = `/api/v1/jobs/${job.id}`;
  const page = await openPhone();
  await signIn(page);
  await openJob(page, job);
  await line.cut(context);
  await page.getByLabel(/^Work done/).fill('Written on site');
  await page.getByRole('button', { name: t('form.send') }).click();
  await page.getByRole('link', { name: t('common.back') }).click();
  await openJob(page, cancelled);
  await step(page, 'Accepted');

  // Meanwhile, in the office.
  const form = await admin.get<FormResponse>(`${url}/form-response`);
  await admin.put(`${url}/form-response`, { version: form.version, answers: { work_done: 'Written in the office' } });
  const workflows = await admin.get<Array<{ statuses: Array<{ id: string; category: string }> }>>('/api/v1/workflows');
  const cancel = workflows[0]!.statuses.find((s) => s.category === 'cancelled')!.id;
  await admin.post(`/api/v1/jobs/${cancelled.id}/transitions`, { version: cancelled.version, toStatusId: cancel, reason: 'Customer called' });

  // 10. The conflict is found, both answers are shown, and the server keeps its own until then.
  await line.restore(context);
  await page.getByRole('link', { name: t('nav.jobs'), exact: true }).click();
  await expect(page.getByText(t('jobs.conflict'))).toBeVisible();
  await openJob(page, job);
  const conflict = card(page, 'conflict.title');
  await expect(conflict.getByText(t('conflict.theirs', { value: 'Written in the office' }))).toBeVisible();
  expect((await admin.get<FormResponse>(`${url}/form-response`)).answers).toEqual({ work_done: 'Written in the office' });
  await expect(conflict.getByRole('button', { name: t('conflict.apply') })).toBeDisabled();
  await conflict.getByLabel(t('conflict.mine', { value: 'Written on site' })).check();
  await conflict.getByRole('button', { name: t('conflict.apply') }).click();
  await expect(conflict).toBeHidden();
  await expect.poll(async () => (await admin.get<FormResponse>(`${url}/form-response`)).answers).toEqual({ work_done: 'Written on site' });

  // Work on the cancelled job waits for a supervisor, and the worker hears the decision.
  await page.getByRole('link', { name: t('nav.sync') }).click();
  await expect(page.getByText(t('reason.job_cancelled'))).toBeVisible();
  await signInToOffice(desk, workspace, workspace.admin.email);
  await desk.getByRole('link', { name: office('nav.reviews') }).click();
  await desk.getByRole('link', { name: office('job.numbered', { n: cancelled.number }) }).click();
  await expect(desk.getByText(office('review.reason.job_cancelled'))).toBeVisible();
  await expect(desk.getByText('Accepted', { exact: true })).toBeVisible();
  const reject = desk.getByRole('button', { name: office('review.reject') });
  await expect(reject).toBeDisabled();
  await desk.getByLabel(office('common.notes')).fill('Not needed any more');
  await reject.click();
  await expect(desk.getByText(office('review.rejected'), { exact: true })).toBeVisible();
  await page.getByRole('button', { name: t('sync.now') }).click();
  await expect(page.getByText('Not needed any more')).toBeVisible();
});

test('waiting work is sent in the background after the app was closed', async () => {
  const job = await assignedJob('Measure the airflow');
  const page = await openPhone();
  await signIn(page);
  const browser = await context.newCDPSession(page);
  let registrationId = '';
  browser.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
    registrationId = registrations.find((r) => r.scopeURL.startsWith(workspace.url) && !r.isDeleted)?.registrationId ?? registrationId;
  });
  await browser.send('ServiceWorker.enable');
  await openJob(page, job);
  await line.cut(context);
  await expect(page.getByText(t('net.offline'))).toBeVisible();
  const readings = card(page, 'reading.title');
  await readings.getByLabel(t('reading.name')).fill('Airflow');
  await readings.getByLabel(t('reading.value')).fill('4.2');
  await readings.getByRole('button', { name: t('common.add') }).click();
  await expect(readings.getByText('4.2')).toBeVisible();

  // No window of the app is left. Only the service worker can send now.
  await page.goto('about:blank');
  expect(await admin.get<Reading[]>(`/api/v1/jobs/${job.id}/readings`)).toEqual([]);
  await line.restore(context);
  expect(registrationId).not.toBe('');
  await browser.send('ServiceWorker.dispatchSyncEvent', { origin: workspace.url, registrationId, tag: 'cf-sync', lastChance: false });
  await expect.poll(async () => (await admin.get<Reading[]>(`/api/v1/jobs/${job.id}/readings`)).map((r) => r.value)).toEqual([4.2]);
});

test('a blocked phone stops, keeps its unsent work, and every screen reads right to left', async ({ page: desk }) => {
  const job = await assignedJob('Inspect the duct');
  const page = await openPhone();
  await signIn(page);
  await page.getByRole('link', { name: t('nav.account') }).click();
  await page.getByRole('button', { name: 'العربية' }).click();
  const ar = say('ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  for (const [link, heading] of [['nav.jobs', 'jobs.title'], ['nav.scan', 'scan.title'], ['nav.sync', 'sync.title'], ['nav.account', 'account.title']] as const) {
    await page.getByRole('link', { name: ar(link), exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: ar(heading) })).toBeVisible();
    await expectNoSidewaysScroll(page);
  }
  await page.getByRole('link', { name: ar('nav.jobs'), exact: true }).click();
  await page.getByRole('link', { name: ar('jobs.number', { number: job.number }) }).click();
  await expectNoSidewaysScroll(page);
  await line.cut(context);
  await page.getByRole('button', { name: ar('job.moveTo', { status: 'Accepted' }) }).click();

  // The administrator blocks every phone of this person that is still in use.
  await signInToOffice(desk, workspace, workspace.admin.email);
  await desk.goto(`${workspace.url}/staff/devices`);
  const block = desk.getByRole('button', { name: `${office('device.block')} ${worker.name}` });
  await expect(block.first()).toBeVisible();
  for (let left = await block.count(); left > 0; left--) {
    await block.first().click();
    await desk.getByRole('dialog').getByRole('button', { name: office('device.block'), exact: true }).click();
    await expect(block).toHaveCount(left - 1);
  }
  await line.restore(context);
  await expect(page.getByText(ar('net.revoked'))).toBeVisible();
  await expect(page.getByText('Harbour Offices')).toHaveCount(0);
  await page.getByRole('link', { name: ar('nav.sync') }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: ar('sync.export') }).click();
  expect((await download).suggestedFilename()).toBe('unsent-work.json');
  expect((await admin.get<Job>(`/api/v1/jobs/${job.id}`)).status.category).toBe('pending');
});

// Desktop Edge has no code reader of its own, so this is the one that ships with the app.
test('equipment is found offline by pointing the camera at its QR code', async () => {
  // The film below shows this code: the first equipment number of every company.
  expect(assetCode).toBe('AST-000001');
  const film = path.join(profile, '..', `${path.basename(profile)}.y4m`);
  filmOfCode(film);
  try {
    const job = await assignedJob('Find the unit by its label');
    const page = await openPhone(false, [
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${film}`,
    ]);
    await signIn(page);
    await expect(page.getByRole('link', { name: t('jobs.number', { number: job.number }) })).toBeVisible();
    await line.cut(context);

    await page.getByRole('link', { name: t('nav.scan') }).click();
    await page.getByRole('button', { name: t('scan.start') }).click();
    await expect(page.getByRole('heading', { name: 'Rooftop unit' }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: t('jobs.number', { number: job.number }) })).toBeVisible();
    // The camera is let go as soon as a code was read.
    await expect(page.locator('video')).toHaveCount(0);
  } finally {
    rmSync(film, { force: true });
  }
});
