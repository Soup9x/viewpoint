import { expect, type Page } from '@playwright/test';

export const tile = (page: Page, name: string) => page.locator('.tile').filter({ has: page.locator('.tile-name', { hasText: new RegExp(`^${name}$`) }) });

export async function signIn(page: Page, username: string) {
  await page.goto('/');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill('viewpoint-demo');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(tile(page, 'Bar 1')).toBeVisible();
}
