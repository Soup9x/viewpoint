import { expect, test } from '@playwright/test';
import { signIn } from './helpers.ts';

test('an admin opens the server console from a computer', async ({ page }, info) => {
  test.skip(info.project.name !== 'computer');
  await signIn(page, 'admin');
  await page.getByRole('button', { name: /Admin/ }).last().click();
  await page.getByRole('link', { name: 'Server console' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(page.getByText('TVs answering')).toBeVisible();
  await expect(page.getByRole('img', { name: /^Processor/ })).toBeVisible();
  await page.getByRole('link', { name: 'Logs' }).click();
  await expect(page.getByText(/Viewpoint started, version/).first()).toBeVisible();
  await page.getByLabel('Search the log').fill('no such line');
  await expect(page.getByText('Nothing matches.')).toBeVisible();
  await page.getByRole('link', { name: 'Updates' }).click();
  await expect(page.getByRole('heading', { name: 'How to update' })).toBeVisible();
  await page.getByRole('link', { name: 'Errors' }).click();
  await expect(page.getByRole('heading', { name: 'Errors' })).toBeVisible();
});

test('anyone else is turned away', async ({ page }, info) => {
  test.skip(info.project.name !== 'computer');
  await signIn(page, 'manager');
  await page.goto('/console');
  await expect(page.getByRole('heading', { name: 'Only for admins' })).toBeVisible();
});

test('the phone app has no way to the console', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone');
  await signIn(page, 'admin');
  await page.getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('button', { name: 'Change password' })).toBeVisible();
  await expect(page.getByText('Server console')).toHaveCount(0);
  await page.goto('/console');
  await expect(page).toHaveURL(/\/$/);
});
