/** A dispatcher's working day, run once in English and once in Arabic. */
import { expect, type Page, test } from '@playwright/test';
import {
  createWorkspace, expectNoSidewaysScroll, type Language, open, signIn, type Staff, words, type Workspace,
} from './support/world.js';

const DAY = '2027-03-10';

for (const language of ['en', 'ar'] as const) {
  test.describe(`dispatcher day (${language})`, () => {
    let workspace: Workspace;
    let dispatcher: Staff;
    let first: Staff;
    let second: Staff;

    test.beforeAll(async () => {
      workspace = await createWorkspace(`day-${language}`);
      dispatcher = await workspace.invite('Dana Dispatch', ['dispatcher']);
      first = await workspace.invite('Faisal Tech', ['field_worker']);
      second = await workspace.invite('Sana Tech', ['field_worker']);
    });

    test('takes a call, books the work, rearranges it and reports a problem', async ({ page }, info) => {
      const t = words(language);
      const problems: string[] = [];
      page.on('pageerror', (error) => problems.push(error.message));
      page.on('response', (response) => {
        if (response.status() >= 500) problems.push(`${response.status()} ${response.url()}`);
      });

      await signIn(page, workspace, dispatcher.email, language);
      await checkDirection(page, language);
      await expect(page.getByRole('heading', { name: t('dashboard.welcome', { name: dispatcher.name }) })).toBeVisible();
      // Only what a dispatcher may use is offered.
      const menu = page.getByRole('navigation', { name: t('nav.main') });
      await expect(menu.getByRole('link', { name: t('nav.settings'), exact: true })).toHaveCount(0);
      await expect(menu.getByRole('link', { name: t('nav.audit'), exact: true })).toHaveCount(0);

      // A new customer rings.
      await open(page, language, 'nav.customers');
      await page.getByRole('button', { name: t('customer.new') }).click();
      let dialog = page.getByRole('dialog');
      await dialog.getByLabel(t('common.name'), { exact: true }).fill('Marina Heights برج المارينا');
      await dialog.getByLabel(t('common.phone'), { exact: true }).fill('+971500000001');
      await dialog.getByLabel(t('common.address'), { exact: true }).fill('Dubai Marina, Tower 4');
      await dialog.getByLabel(t('common.latitude'), { exact: true }).fill('25.0805');
      await dialog.getByLabel(t('common.longitude'), { exact: true }).fill('55.1403');
      await dialog.getByRole('button', { name: t('common.create'), exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: /Marina Heights/ })).toBeVisible();

      // Two visits are wanted, not yet timed.
      const jobNumbers: string[] = [];
      for (const description of ['AC not cooling', 'Water leaking from unit']) {
        await open(page, language, 'nav.customers');
        await page.getByRole('link', { name: /Marina Heights/ }).click();
        await page.getByRole('button', { name: t('job.new') }).click();
        dialog = page.getByRole('dialog');
        await dialog.getByLabel(t('job.type'), { exact: true }).selectOption({ label: 'AC service' });
        await dialog.getByLabel(t('common.description'), { exact: true }).fill(description);
        await dialog.getByRole('button', { name: t('common.create'), exact: true }).click();
        const heading = page.getByRole('heading', { level: 1 });
        await expect(heading).toContainText(/\d/);
        jobNumbers.push((await heading.innerText()).match(/\d+/)![0]);
      }
      const [cooling, leak] = jobNumbers as [string, string];

      // Book the first from the queue on the dispatch board.
      await open(page, language, 'nav.dispatch');
      await page.getByLabel(t('dispatch.day'), { exact: true }).fill(DAY);
      await assign(page, language, cooling, first.name, '09:00', '10:00');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const firstRow = page.getByRole('group', { name: first.name });
      const secondRow = page.getByRole('group', { name: second.name });
      await expect(firstRow.getByRole('button', { name: new RegExp(`#${cooling}`) })).toBeVisible();

      // The same person cannot be in two places: the server refuses, and the screen says why.
      await assign(page, language, leak, first.name, '09:30', '10:30');
      dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('alert')).toContainText(
        language === 'ar' ? t('error.ASSIGNMENT_OVERLAP') : /book/i,
      );
      await dialog.getByLabel(t('job.technician'), { exact: true }).selectOption({ label: second.name });
      await dialog.getByRole('button', { name: t('job.assign'), exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(secondRow.getByRole('button', { name: new RegExp(`#${leak}`) })).toBeVisible();
      await expect(page.getByText(t('dispatch.queueEmpty'))).toBeVisible();

      // Plans change: the first visit moves to the other technician in the afternoon.
      await firstRow.getByRole('button', { name: new RegExp(`#${cooling}`) }).click();
      await page.getByRole('dialog').getByRole('button', { name: t('job.reassign'), exact: true }).click();
      dialog = page.getByRole('dialog');
      await dialog.getByLabel(t('job.technician'), { exact: true }).selectOption({ label: second.name });
      await dialog.getByLabel(t('job.start'), { exact: true }).fill('14:00');
      await dialog.getByLabel(t('job.end'), { exact: true }).fill('15:00');
      await dialog.getByRole('button', { name: t('job.reassign'), exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(secondRow.getByRole('button', { name: new RegExp(`#${cooling}`) })).toBeVisible();
      await expect(firstRow.getByRole('button')).toHaveCount(0);
      await checkLayout(page, language);
      await page.screenshot({ fullPage: true, path: info.outputPath('dispatch-desktop.png') });

      // The same board on a tablet held upright.
      await page.setViewportSize({ width: 820, height: 1180 });
      await expectNoSidewaysScroll(page);
      await page.screenshot({ fullPage: true, path: info.outputPath('dispatch-tablet.png') });
      await page.setViewportSize({ width: 1366, height: 900 });

      // The calendar and the map show the same day.
      await open(page, language, 'nav.calendar');
      await page.goto(`${workspace.url}/calendar?view=week&day=${DAY}`);
      await expect(page.getByRole('link', { name: new RegExp(`#${cooling}`) })).toBeVisible();
      await expect(page.getByRole('link', { name: new RegExp(`#${leak}`) })).toBeVisible();
      await expectNoSidewaysScroll(page);
      await page.screenshot({ fullPage: true, path: info.outputPath('calendar.png') });
      await open(page, language, 'nav.map');
      await page.getByLabel(t('dispatch.day'), { exact: true }).fill(DAY);
      await expect(page.getByRole('link', { name: `#${cooling}` })).toBeVisible();
      await page.screenshot({ fullPage: true, path: info.outputPath('map.png') });

      // The technician rings: nobody is home.
      await page.getByRole('link', { name: `#${leak}` }).click();
      await page.getByRole('button', { name: t('job.raise'), exact: true }).click();
      dialog = page.getByRole('dialog');
      await dialog.getByLabel(t('job.exception'), { exact: true }).selectOption('no_show');
      await dialog.getByLabel(t('common.reason'), { exact: true }).fill('Nobody at home');
      await dialog.getByRole('button', { name: t('common.save'), exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByText(t('exception.no_show'), { exact: true }).first()).toBeVisible();
      // Progressing and resolving belong to other roles.
      await expect(page.getByRole('button', { name: t('job.resolve') })).toHaveCount(0);
      await expect(page.getByText(t('job.noMoves'))).toBeVisible();
      await page.screenshot({ fullPage: true, path: info.outputPath('job.png') });

      // Finding the work again.
      await open(page, language, 'nav.jobs');
      await page.getByLabel(t('job.search'), { exact: true }).fill(leak);
      await expect(page.getByRole('row')).toHaveCount(2);
      await page.getByRole('navigation', { name: t('nav.main') }).getByRole('link', { name: t('nav.dashboard') }).click();
      await expect(page.getByRole('link', { name: new RegExp(t('dashboard.exceptions')) })).toContainText('1');
      await checkDirection(page, language);

      await page.getByRole('button', { name: t('app.signOut') }).click();
      await expect(page.getByRole('heading', { name: t('auth.signIn') })).toBeVisible();
      expect(problems).toEqual([]);

      // The books agree with the screen.
      const record = await (await workspace.as(workspace.admin.email)).get<{
        items: Array<{ exception: string | null; assignments: Array<{ userId: string }> }>;
      }>('/api/v1/jobs?sort=number&order=asc');
      expect(record.items.map((job) => job.assignments.map((a) => a.userId))).toEqual([[second.id], [second.id]]);
      expect(record.items.map((job) => job.exception)).toEqual([null, 'no_show']);

      // Hiding a button is not the boundary: the server refuses the same things itself.
      const direct = await workspace.as(dispatcher.email);
      expect(await direct.status('/api/v1/settings')).toBe(403);
      expect(await direct.status('/api/v1/audit-log')).toBe(403);
    });
  });
}

/** From the queue of the dispatch board. */
async function assign(page: Page, language: Language, job: string, technician: string, start: string, end: string): Promise<void> {
  const t = words(language);
  await page.getByRole('button', { name: t('job.assignTo', { n: job }) }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(t('job.technician'), { exact: true }).selectOption({ label: technician });
  await dialog.getByLabel(t('job.start'), { exact: true }).fill(start);
  await dialog.getByLabel(t('job.end'), { exact: true }).fill(end);
  await dialog.getByRole('button', { name: t('job.assign'), exact: true }).click();
}

async function checkDirection(page: Page, language: Language): Promise<void> {
  const html = page.locator('html');
  await expect(html).toHaveAttribute('dir', language === 'ar' ? 'rtl' : 'ltr');
  await expect(html).toHaveAttribute('lang', language);
}

/** Right to left means mirrored: the menu and the start of the time axis are on the right. */
async function checkLayout(page: Page, language: Language): Promise<void> {
  const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!;
  const menu = await box('.sidebar');
  const content = await box('main');
  const early = await box('.track .tick >> nth=0');
  const late = await box('.track .tick >> nth=3');
  if (language === 'ar') {
    expect(menu.x).toBeGreaterThan(content.x);
    expect(early.x).toBeGreaterThan(late.x);
  } else {
    expect(menu.x).toBeLessThan(content.x);
    expect(early.x).toBeLessThan(late.x);
  }
  await expectNoSidewaysScroll(page);
}
