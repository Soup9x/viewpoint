import { expect, test, type Page } from '@playwright/test';
import { signIn, tile } from './helpers.ts';

// Channel and event picking comes after launch. It runs on its own server with --channels.
test.use({ baseURL: 'http://localhost:8124' });

const openGames = async (page: Page, isPhone: boolean) => {
  if (isPhone) await page.getByRole('link', { name: 'On now' }).click();
};

test('put a game on two TVs, then undo it', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await signIn(page, 'shift');
  await expect(tile(page, 'Patio 1')).toContainText('Off');
  const before = await tile(page, 'Bar 1').locator('.tile-title').innerText();

  await openGames(page, info.project.name === 'phone');
  const game = page.locator('.pick', { hasText: 'EverPass' }).first();
  const title = await game.locator('b').innerText();
  await game.click();
  await tile(page, 'Bar 1').click();
  await tile(page, 'Patio 1').click();
  await expect(tile(page, 'Dining 2')).toHaveAttribute('aria-disabled', /./);
  await page.getByRole('button', { name: 'Show on 2 screens' }).click();
  await expect(tile(page, 'Bar 1')).toContainText(title);
  await expect(tile(page, 'Patio 1')).toContainText(title);

  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(tile(page, 'Patio 1')).toContainText('Off');
  await expect(tile(page, 'Bar 1')).toContainText(before);
  expect(errors).toEqual([]);
});

test('changing the shared group asks about the sound first', async ({ page }) => {
  await signIn(page, 'shift');
  const before = await tile(page, 'Big Four').locator('.tile-detail').innerText();
  await tile(page, 'Big Four').click();
  const other = page.locator('.pick:not(.current)').first();
  await other.click();
  await expect(page.getByRole('dialog')).toContainText('speakers around the building');
  await page.getByRole('button', { name: 'Leave it' }).click();
  await expect(tile(page, 'Big Four').locator('.tile-detail')).toHaveText(before);
});
