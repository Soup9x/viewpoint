import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers.ts';

const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

test('set a closing time, stay open late once, and close for a holiday', async ({ page }) => {
  await signIn(page, 'manager');
  await page.goto('/#schedules');
  await page.getByRole('button', { name: 'New schedule' }).click();
  await page.getByLabel('Name').fill('Late closing');
  await page.getByLabel('What it does').selectOption({ label: 'Turn every TV off' });
  await page.getByLabel('Time').fill('04:58');
  await expect(page.getByText('count as the night before')).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).click();
  const card = page.locator('.schedule', { hasText: 'Late closing' });
  await expect(card).toContainText('Every day');
  await expect(card).toContainText('Next:');

  await page.getByRole('button', { name: 'Change Late closing once' }).click();
  await page.getByLabel('New time').fill('04:59');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(card).toContainText('(changed)');
  await fits(page);

  await page.getByRole('button', { name: 'Add a day' }).click();
  await page.getByLabel('Date').fill('2099-12-25');
  await expect(page.getByLabel('Late closing time')).toHaveValue('04:58');
  await page.getByLabel('Name (optional)').fill('Holiday');
  await page.getByLabel('Closed, so nothing runs').check();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Closed. Nothing runs')).toBeVisible();

  page.on('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Edit Late closing' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(card).toHaveCount(0);
  while (await page.locator('.cards .card').count()) {
    const left = await page.locator('.cards .card').count();
    await page.locator('.cards .card').first().getByRole('button').click();
    await page.getByRole('button', { name: 'Back to normal' }).click();
    await expect(page.locator('.cards .card')).toHaveCount(left - 1);
  }
});

test('a preset sets the speakers too, and undo puts them back', async ({ page }) => {
  await signIn(page, 'manager');
  await page.goto('/#presets');
  await page.getByRole('button', { name: 'New preset' }).click();
  await page.getByLabel('Name').fill('Quiet patio');
  await page.getByLabel('Patio speakers', { exact: true }).check();
  await page.getByLabel('Patio speakers volume').fill('12');
  await fits(page);
  await page.getByRole('button', { name: 'Save' }).click();
  const card = page.locator('.card', { hasText: 'Quiet patio' });
  await expect(card).toContainText('Patio speakers at 12');
  await card.getByRole('button', { name: 'Use' }).click();
  await page.getByRole('button', { name: 'Change it' }).click();
  await page.goto('/#sound');
  const patio = page.locator('.zone', { hasText: 'Patio speakers' }).locator('output');
  await expect(patio).toHaveText('12');
  await page.locator('.topbar .undo').click();
  await page.getByRole('button', { name: 'Change it' }).click();
  await expect(patio).not.toHaveText('12');
  await page.goto('/#presets');
  page.on('dialog', (d) => void d.accept());
  await card.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(card).toHaveCount(0);
});
