import { expect, test } from '@playwright/test';
import { signIn, tile } from './helpers.ts';

test.beforeEach(({}, info) => test.skip(info.project.name !== 'phone', 'phones only'));

test('the phone list says what is only a guess, on the list and the map', async ({ page }) => {
  await signIn(page, 'shift');
  await expect(tile(page, 'Bar 4').getByText('Last sent')).toBeVisible();
  await expect(tile(page, 'Bar 1').getByText('Last sent')).toHaveCount(0);
  await page.getByRole('button', { name: 'Map' }).click();
  await expect(tile(page, 'Bar 4').getByText('Last sent')).toBeVisible();
  await tile(page, 'Bar 4').click();
  await expect(page.getByText("can't report back")).toBeVisible();
});

test('a TV that does not answer says so in full on the map', async ({ page }) => {
  await signIn(page, 'admin');
  const practice = (name: string) => page.evaluate(async (action) => {
    const state = await (await fetch('/api/state')).json();
    const id = state.screens.find((s: { name: string }) => s.name === 'Bar 2').tvs[0].id;
    const res = await fetch(`/api/simulate/${id}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-viewpoint': '1' }, body: JSON.stringify({ action }) });
    if (!res.ok) throw new Error(String(res.status));
  }, name);
  await practice('offline');
  try {
    await page.getByRole('button', { name: 'Map' }).click();
    await tile(page, 'Bar 2').click();
    await page.getByRole('button', { name: /^EverPass/ }).click();
    await expect(page.locator('.dock .note.bad')).toContainText('Check that it has power');
    const foot = tile(page, 'Bar 2').locator('.tile-foot');
    await expect(foot).toHaveText('No answer');
    expect(await foot.evaluate((e) => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight)).toBe(true);
  } finally {
    await practice('online');
  }
});

test('the remote never covers the TV you tapped', async ({ page }) => {
  await signIn(page, 'shift');
  for (const name of ['Big Four', 'Patio 1']) {
    await tile(page, name).click();
    const dock = page.getByRole('complementary', { name: 'Remote' });
    await expect(dock).toBeVisible();
    await expect(async () => {
      const [t, d] = [(await tile(page, name).boundingBox())!, (await dock.boundingBox())!];
      expect(t.y + t.height).toBeLessThanOrEqual(d.y);
    }).toPass({ timeout: 3000 });
    await page.getByRole('button', { name: 'Done' }).click();
  }
});

test('works with the phone on its side', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await signIn(page, 'shift');
  await tile(page, 'Bar 1').click();
  await expect(tile(page, 'Bar 1')).toBeInViewport({ ratio: 1 });
  for (const name of ['Turn off', 'Done']) await expect(page.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: /^EverPass/ })).toBeInViewport({ ratio: 1 });
});

test('waking the phone gets a new picture, and says so when it can’t', async ({ page, context }) => {
  await signIn(page, 'shift');
  const wake = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const stream = page.waitForRequest('**/api/stream');
  await wake();
  await stream;
  await expect(page.getByRole('alert')).toHaveCount(0);
  await context.setOffline(true);
  await wake();
  await expect(page.getByRole('alert')).toContainText('may be out of date');
  await context.setOffline(false);
  await expect(page.getByRole('alert')).toHaveCount(0, { timeout: 10_000 });
});

test('can be added to the home screen', async ({ page, request }) => {
  await page.goto('/');
  const manifest = await (await request.get('/site.webmanifest')).json();
  expect(manifest).toMatchObject({ name: 'Viewpoint', display: 'standalone', start_url: '/' });
  for (const icon of [...manifest.icons.map((i: { src: string }) => i.src), '/apple-touch-icon.png', '/favicon.ico', '/havron-logo.svg']) {
    expect((await request.get(icon)).status(), icon).toBe(200);
  }
});

test('shows a code to scan only when the address works from a phone', async ({ page }) => {
  await signIn(page, 'staff');
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Open on a phone' }).click();
  await expect(page.getByText('only works on this computer')).toBeVisible();
  await expect(page.locator('.qr')).toHaveCount(0);
});
