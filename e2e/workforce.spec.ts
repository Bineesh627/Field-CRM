/** Rosters and leave as a dispatcher meets them, in English and in Arabic. */
import { expect, test } from '@playwright/test';
import {
  createWorkspace, type Language, open, signIn, type Staff, words, type Workspace,
} from './support/world.js';

const DAY = '2027-03-10';

for (const language of ['en', 'ar'] as const satisfies readonly Language[]) {
  test.describe(`team schedule (${language})`, () => {
    let workspace: Workspace;
    let dispatcher: Staff;
    let tech: Staff;
    let jobNumber: string;

    test.beforeAll(async () => {
      workspace = await createWorkspace(`team-${language}`);
      dispatcher = await workspace.invite('Dana Dispatch', ['dispatcher']);
      tech = await workspace.invite('Faisal Tech', ['field_worker']);
      const admin = await workspace.as(workspace.admin.email);
      const customer = await admin.post<{ id: string }>('/api/v1/customers', { name: 'Creek Villas' });
      const types = await admin.get<Array<{ id: string }>>('/api/v1/job-types');
      jobNumber = (await admin.post<{ number: string }>('/api/v1/jobs', { customerId: customer.id, jobTypeId: types[0]!.id })).number;
    });

    test('rosters a technician, sees approved leave and is refused a booking in it', async ({ page }, info) => {
      const t = words(language);
      const problems: string[] = [];
      page.on('pageerror', (error) => problems.push(error.message));
      page.on('response', (response) => {
        if (response.status() >= 500) problems.push(`${response.status()} ${response.url()}`);
      });
      const dialog = page.getByRole('dialog');
      const row = page.getByRole('group', { name: tech.name });
      const board = async () => {
        await open(page, language, 'nav.dispatch');
        await page.getByLabel(t('dispatch.day'), { exact: true }).fill(DAY);
      };
      const tryToBook = async (start: string, end: string) => {
        await page.getByRole('button', { name: t('job.assignTo', { n: jobNumber }) }).click();
        await dialog.getByLabel(t('job.start'), { exact: true }).fill(start);
        await dialog.getByLabel(t('job.end'), { exact: true }).fill(end);
        await dialog.getByLabel(t('job.technician'), { exact: true }).selectOption(tech.id);
        await dialog.getByRole('button', { name: t('job.assign'), exact: true }).click();
      };

      // A morning shift.
      await signIn(page, workspace, dispatcher.email, language);
      await page.goto(`${workspace.url}/team/shifts?day=${DAY}`);
      await page.getByRole('button', { name: t('shift.new') }).click();
      await dialog.getByLabel(t('team.person'), { exact: true }).selectOption(tech.id);
      await dialog.getByLabel(t('common.date'), { exact: true }).fill(DAY);
      await dialog.getByLabel(t('job.end'), { exact: true }).fill('12:00');
      await dialog.getByRole('button', { name: t('common.create'), exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole('cell', { name: tech.name })).toBeVisible();

      // The afternoon is now closed.
      await board();
      await expect(row.getByText(t('dispatch.offShift'))).toBeVisible();
      await tryToBook('14:00', '15:00');
      await expect(dialog.getByRole('alert')).toContainText(language === 'ar' ? t('error.ASSIGNEE_OFF_SHIFT') : /shift/i);
      await dialog.getByRole('button', { name: t('common.cancel') }).click();
      await page.getByRole('button', { name: t('app.signOut') }).click();

      // The technician checks in and asks for the day off.
      await signIn(page, workspace, tech.email, language);
      await open(page, language, 'nav.team');
      await page.getByRole('button', { name: t('leave.new') }).click();
      await dialog.getByLabel(t('leave.from'), { exact: true }).fill(DAY);
      await dialog.getByLabel(t('leave.to'), { exact: true }).fill(DAY);
      await dialog.getByRole('button', { name: t('common.create'), exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole('cell', { name: t('leaveStatus.pending'), exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: t('leave.approve') })).toHaveCount(0);
      await page.getByRole('link', { name: t('team.attendance') }).click();
      await page.getByRole('button', { name: t('attendance.checkIn'), exact: true }).click();
      await page.getByRole('button', { name: t('attendance.checkOut'), exact: true }).click();
      await expect(page.getByRole('button', { name: t('attendance.checkIn'), exact: true })).toBeVisible();
      await page.getByRole('button', { name: t('app.signOut') }).click();

      // Approval, then the dispatcher sees it and cannot book over it.
      await signIn(page, workspace, workspace.admin.email, language);
      await open(page, language, 'nav.team');
      await page.getByRole('button', { name: t('leave.approve'), exact: true }).click();
      await expect(page.getByRole('cell', { name: t('leaveStatus.approved'), exact: true })).toBeVisible();
      await page.getByRole('button', { name: t('app.signOut') }).click();

      await signIn(page, workspace, dispatcher.email, language);
      await board();
      await expect(row.getByText(t('dispatch.onLeave'))).toBeVisible();
      await page.screenshot({ fullPage: true, path: info.outputPath('board-leave.png') });
      await tryToBook('09:00', '10:00');
      await expect(dialog.getByRole('alert')).toContainText(language === 'ar' ? t('error.ASSIGNEE_ON_LEAVE') : /leave/i);
      await dialog.getByRole('button', { name: t('common.cancel') }).click();

      await page.goto(`${workspace.url}/calendar?view=week&day=${DAY}`);
      await expect(page.getByText(t('calendar.away', { names: tech.name }))).toBeVisible();
      await page.screenshot({ fullPage: true, path: info.outputPath('calendar-leave.png') });
      expect(problems).toEqual([]);
    });
  });
}

test('the map suggests a shorter visit order and changes no booking', async ({ page }) => {
  const t = words('en');
  const workspace = await createWorkspace('route');
  const tech = await workspace.invite('Faisal Tech', ['field_worker']);
  const admin = await workspace.as(workspace.admin.email);
  const types = await admin.get<Array<{ id: string }>>('/api/v1/job-types');
  // Booked west, far east, then back to the middle.
  for (const [hour, lng] of [[5, 55.0], [7, 55.4], [9, 55.2]] as const) {
    const customer = await admin.post<{ id: string }>('/api/v1/customers', { name: `Site ${lng}`, lat: 25.1, lng });
    const job = await admin.post<{ id: string; version: number }>('/api/v1/jobs', {
      customerId: customer.id, jobTypeId: types[0]!.id,
      startsAt: `${DAY}T0${hour}:00:00.000Z`, endsAt: `${DAY}T0${hour}:30:00.000Z`,
    });
    await admin.post(`/api/v1/jobs/${job.id}/assign`, { version: job.version, userId: tech.id });
  }
  const bookings = () => admin.get<{ items: Array<{ version: number; assignments: unknown[] }> }>('/api/v1/jobs?sort=number&order=asc');
  const before = await bookings();

  const writes: string[] = [];
  await signIn(page, workspace, workspace.admin.email);
  page.on('request', (request) => {
    if (request.method() !== 'GET' && !request.url().includes('/auth/')) writes.push(request.url());
  });
  await page.goto(`${workspace.url}/map?day=${DAY}&assignedTo=${tech.id}`);
  const card = page.getByRole('region', { name: t('map.suggest') });
  await expect(card.getByRole('listitem')).toHaveText([/Site 55( |$)/, /Site 55\.2/, /Site 55\.4/]);
  await expect(card.getByText(t('map.suggestNote'))).toBeVisible();
  await expect(card.getByRole('button')).toHaveCount(0);
  expect(writes).toEqual([]);
  expect((await bookings()).items).toEqual(before.items);
});
