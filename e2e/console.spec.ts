import { expect, test } from '@playwright/test';
import type { Updates } from '../src/shared/console.ts';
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
  await expect(page.getByText('This copy wasn’t made by the installer')).toBeVisible();
  await page.getByRole('link', { name: 'Errors' }).click();
  await expect(page.getByRole('heading', { name: 'Errors' })).toBeVisible();
});

test('an admin installs an update, and the page follows it through the restart', async ({ page }, info) => {
  test.skip(info.project.name !== 'computer');
  const [old, newest] = ['a'.repeat(40), 'b'.repeat(40)];
  const at = Date.now() - 3600_000;
  const found = { at, commit: newest, apart: false, behind: 1, changes: [{ title: 'Fix undo', at }] };
  const run = { id: '1', at, by: 'Admin', from: old, to: newest, state: 'working', step: 'build', endedAt: null, log: null } as const;
  // The demo isn't an install, so the server's side is made up here.
  let now: Updates = { version: '0.1.0-aaaaaaa', commit: old, builtAt: at, startedAt: at, repo: 'example/viewpoint', canInstall: true, found: null, runs: [], backups: [] };
  let down = false;
  let sent: unknown;
  await page.route('**/api/console/updates', (r) => (down ? r.abort() : r.fulfill({ json: now })));
  await page.route('**/api/console/updates/check', (r) => { now = { ...now, found }; return r.fulfill({ json: found }); });
  await page.route('**/api/console/updates/install', (r) => { sent = r.request().postDataJSON(); now = { ...now, runs: [run] }; return r.fulfill({ json: { ok: true } }); });

  await signIn(page, 'admin');
  await page.goto('/console#updates');
  await page.getByRole('button', { name: 'Check now' }).click();
  await expect(page.getByText('Update available')).toBeVisible();
  await expect(page.getByText('Fix undo')).toBeVisible();
  await page.getByRole('button', { name: 'Install bbbbbbb' }).click();
  await page.getByLabel('Your password').fill('viewpoint-demo');
  await page.getByRole('button', { name: 'Install update' }).click();
  await expect(page.getByText('Preparing the new version, now')).toBeVisible();
  expect(sent).toEqual({ commit: newest, password: 'viewpoint-demo' });
  down = true;
  await expect(page.getByText('Viewpoint is restarting.')).toBeVisible();
  now = { ...now, version: '0.1.0-bbbbbbb', commit: newest, found: null, runs: [{ ...run, state: 'installed', step: null, endedAt: Date.now(), log: 'All good' }] };
  down = false;
  await expect(page.getByText('Installed', { exact: true })).toBeVisible();
  await expect(page.getByText('0.1.0-bbbbbbb')).toBeVisible();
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
