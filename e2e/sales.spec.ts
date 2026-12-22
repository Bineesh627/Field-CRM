/** An enquiry becomes a customer with a job booked. */
import { expect, test } from '@playwright/test';
import { createWorkspace, open, signIn, words } from './support/world.js';

const t = words('en');

test('sales follows up a lead and converts it into a customer and a job', async ({ page }) => {
  const workspace = await createWorkspace('sales');
  const person = await workspace.invite('Salma Sales', ['sales_support']);
  await signIn(page, workspace, person.email);

  await open(page, 'en', 'nav.leads');
  await page.getByRole('button', { name: t('lead.new') }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel(t('common.name'), { exact: true }).fill('Noor Villa');
  await dialog.getByLabel(t('common.phone'), { exact: true }).fill('+971500000002');
  await dialog.getByLabel(t('lead.service'), { exact: true }).fill('Annual AC service');
  await dialog.getByRole('button', { name: t('common.create'), exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Noor Villa' })).toBeVisible();

  const followUp = page.getByRole('region', { name: t('lead.followUp') });
  await followUp.getByLabel(t('lead.followUp'), { exact: true }).fill('2027-03-01T10:00');
  await followUp.getByRole('button', { name: t('lead.schedule') }).click();
  await expect(page.getByRole('region', { name: t('lead.timeline') }).getByText(t('activity.follow_up_scheduled'))).toBeVisible();

  await page.getByRole('button', { name: t('lead.convert') }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel(t('lead.createJob'), { exact: true }).check();
  await dialog.getByLabel(t('job.type'), { exact: true }).selectOption({ label: 'AC service' });
  await dialog.getByLabel(t('common.date'), { exact: true }).fill('2027-03-02');
  await dialog.getByLabel(t('job.start'), { exact: true }).fill('09:00');
  await dialog.getByLabel(t('job.end'), { exact: true }).fill('10:00');
  await dialog.getByRole('button', { name: t('lead.convert'), exact: true }).click();

  await expect(page.getByRole('link', { name: t('lead.viewCustomer') })).toBeVisible();
  await page.getByRole('link', { name: t('lead.viewJob') }).click();
  await expect(page.getByRole('link', { name: 'Noor Villa' })).toBeVisible();
  // Sales may book a visit but not send anyone to it.
  await expect(page.getByRole('button', { name: t('job.assign'), exact: true })).toHaveCount(0);
});
