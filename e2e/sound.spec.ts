import { expect, test } from '@playwright/test';
import { signIn } from './helpers.ts';

test('change the volume, mute and pause', async ({ page }) => {
  await signIn(page, 'shift');
  await page.getByRole('link', { name: 'Sound' }).filter({ visible: true }).click();
  const patio = page.locator('.zone', { hasText: 'Patio speakers' });
  await patio.getByLabel('Patio speakers volume').fill('20');
  await expect(patio.locator('output')).toHaveText('20');
  await patio.getByRole('button', { name: 'Patio speakers louder' }).click();
  await patio.getByRole('button', { name: 'Patio speakers louder' }).click();
  await expect(patio.locator('output')).toHaveText('24');
  await page.waitForTimeout(600);
  await page.reload();
  await expect(patio.locator('output')).toHaveText('24');
  await patio.getByRole('button', { name: 'Mute' }).click();
  await expect(patio).toContainText('Playing, muted');
  await patio.getByRole('button', { name: 'Unmute' }).click();
  await patio.getByRole('button', { name: 'Pause' }).click();
  await expect(patio).toContainText('Not playing');
  await patio.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(patio).not.toContainText('Not playing');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test('an admin adds speakers and removes them', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/#sound');
  await page.getByRole('button', { name: 'Add speakers' }).click();
  await page.getByRole('button', { name: 'Enter an address' }).click();
  await page.getByLabel('Network address').fill('8.8.8.8');
  await page.getByRole('button', { name: 'Find speakers' }).click();
  await expect(page.getByRole('alert')).toContainText('address on your network');
  await page.getByLabel('Network address').fill('192.168.1.50');
  await page.getByRole('button', { name: 'Find speakers' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Restrooms');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.zone', { hasText: 'Restrooms' })).toContainText('Playing');
  await page.getByRole('button', { name: 'Set up Restrooms' }).click();
  page.on('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.zone', { hasText: 'Restrooms' })).toHaveCount(0);
});

test('a speaker found on the network is added in two taps, once', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/#sound');
  await page.getByRole('button', { name: 'Add speakers' }).click();
  await page.getByRole('button', { name: /Practice HEOS/ }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.zone', { hasText: 'Practice HEOS' })).toContainText('Playing');
  await page.getByRole('button', { name: 'Add speakers' }).click();
  await expect(page.getByRole('button', { name: /Practice HEOS.*already added/ })).toBeDisabled();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Set up Practice HEOS' }).click();
  page.on('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.zone', { hasText: 'Practice HEOS' })).toHaveCount(0);
});
