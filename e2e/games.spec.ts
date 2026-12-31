import { expect, test } from '@playwright/test';
import { signIn, tile } from './helpers.ts';

test('pick a game, switch two TVs to DIRECTV, and get told which channel to set', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await signIn(page, 'shift');
  await page.getByRole('link', { name: 'Games' }).click();
  await expect(page.getByText('These games are made up')).toBeVisible();
  const game = page.locator('.pick').first();
  const title = await game.locator('b').innerText();
  const channel = (await game.locator('.source').innerText()).replace('DIRECTV', '').trim();
  await game.click();
  await tile(page, 'Game room 2').click();
  await tile(page, 'Patio 1').click();
  await page.getByRole('button', { name: 'Switch 2 screens' }).click();

  const finish = page.getByRole('region', { name: 'Finish on the box' });
  await expect(finish).toContainText(channel);
  await expect(finish).toContainText(title);
  await expect(finish).toContainText("can't change DIRECTV channels yet");
  // Game room 2 is on infrared, so it's only ever the last thing sent.
  await expect(finish.locator('li', { hasText: 'Game room 2' })).toContainText('Last sent: DIRECTV');
  await expect(finish.locator('li', { hasText: 'Patio 1' })).toContainText('On DIRECTV');
  if (info.project.name === 'phone') await expect(finish.getByRole('button', { name: 'Done' })).toBeInViewport({ ratio: 1 });

  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(finish.locator('li', { hasText: 'Patio 1' })).toContainText('Not on DIRECTV');
  await finish.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('.pick').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('staff can only pick TVs in their own rooms, and only an admin sees the settings', async ({ page }) => {
  await signIn(page, 'staff');
  await page.getByRole('link', { name: 'Games' }).click();
  await page.locator('.pick').first().click();
  await expect(tile(page, 'Bar 1')).toHaveAttribute('aria-disabled', /./);
  await tile(page, 'Dining 1').click();
  await expect(page.getByRole('button', { name: 'Switch Dining 1' })).toBeEnabled();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Set up' })).toHaveCount(0);
});

test('an admin can change a channel number', async ({ page }, info) => {
  // Every size shares one server, so each saves a different number.
  const number = { computer: '4', tablet: '5', phone: '6' }[info.project.name]!;
  await signIn(page, 'admin');
  await page.getByRole('link', { name: 'Games' }).click();
  await page.getByRole('button', { name: 'Set up' }).click();
  await page.getByLabel('NBC', { exact: true }).fill(number);
  await page.getByRole('button', { name: 'Save numbers' }).click();
  await page.getByRole('button', { name: 'Set up' }).click();
  await expect(page.getByLabel('NBC', { exact: true })).toHaveValue(number);
});
