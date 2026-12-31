// Retakes the README pictures: npm run build && node docs/screenshots.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const root = join(import.meta.dirname, '..');
const start = (args, ready, env = {}) => {
  const server = spawn(process.execPath, ['src/server/main.ts', ...args], { cwd: root, env: { ...process.env, ...env } });
  return new Promise((resolve) => {
    let out = '';
    server.stdout.on('data', (c) => {
      out += c;
      const found = ready.exec(out);
      if (found) resolve({ server, found });
    });
  });
};
const [demo, fresh] = await Promise.all([
  start(['--demo', '--port', '8131'], /Password/),
  start(['--port', '8132'], /setup code: (\S+)/, { VIEWPOINT_DB: join(mkdtempSync(join(tmpdir(), 'viewpoint-')), 'v.db') }),
]);
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const open = async (width, height, port) => {
  const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, ignoreHTTPSErrors: true })).newPage();
  page.setDefaultTimeout(8000);
  await page.goto(`http://localhost:${port}`);
  return page;
};
const signedIn = async (width, height) => {
  const page = await open(width, height, 8131);
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('viewpoint-demo');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('.tile').first().waitFor();
  return page;
};
const tap = async (page, ...names) => {
  for (const n of names) await page.locator('.tile').filter({ hasText: n }).first().click();
};
const shot = async (page, name) => {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(import.meta.dirname, 'images', `${name}.png`) });
};
try {
  await Promise.all([
    (async () => {
      const page = await signedIn(1280, 800);
      await tap(page, 'Bar 1', 'Bar 3', 'Patio 1');
      await shot(page, 'overhead');
    })(),
    (async () => {
      const page = await signedIn(1280, 800);
      await page.getByRole('link', { name: 'Setup' }).click();
      await page.getByRole('button', { name: 'Edit layout' }).click();
      await page.locator('.fixture-bar').click();
      await shot(page, 'layout');
    })(),
    (async () => {
      const page = await signedIn(390, 780);
      await tap(page, 'Bar 1', 'Bar 2');
      await shot(page, 'phone-list');
    })(),
    (async () => {
      const page = await signedIn(390, 780);
      await page.getByRole('button', { name: 'Map' }).click();
      await tap(page, 'Bar 3');
      await shot(page, 'phone-map');
    })(),
    (async () => {
      const page = await signedIn(1000, 800);
      await page.getByRole('link', { name: 'Schedules' }).click();
      for (const [name, does, time] of [['Opening', 'Use Opening', '10:00'], ['Closing', 'Turn every TV off', '00:30']]) {
        await page.getByRole('button', { name: 'New schedule' }).click();
        await page.getByLabel('Name').fill(name);
        await page.getByLabel('What it does').selectOption({ label: does });
        await page.getByLabel('Time').fill(time);
        await page.getByRole('button', { name: 'Save' }).click();
        await page.locator('.schedule', { hasText: name }).waitFor();
      }
      await page.getByRole('button', { name: 'Add a day' }).click();
      await page.getByLabel('Date').fill(`${new Date().getFullYear() + 1}-12-25`);
      await page.getByLabel('Name (optional)').fill('Christmas');
      await page.getByLabel('Closed, so nothing runs').check();
      await page.getByRole('button', { name: 'Save' }).click();
      await page.getByText('Closed. Nothing runs').waitFor();
      await page.waitForTimeout(5500);
      await shot(page, 'schedules');
    })(),
    (async () => {
      const page = await open(1000, 800, 8132);
      await page.getByLabel('Setup code').fill(fresh.found[1]);
      await page.getByLabel('Name of the business').fill('The Corner Bar');
      await page.getByLabel('Your name').fill('Alex Admin');
      await page.getByLabel('Username').fill('alex');
      await page.getByLabel('Password').fill('long-enough-1');
      await shot(page, 'first-setup');
      await page.getByRole('button', { name: 'Create the admin account' }).click();
      await page.getByRole('button', { name: 'Create a role' }).click();
      await page.getByRole('button', { name: 'Manager' }).click();
      await shot(page, 'new-role');
      await page.getByRole('button', { name: 'Close' }).click();
      await page.getByRole('button', { name: /^Alex Admin/ }).click();
      await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
      await page.getByRole('button', { name: 'Set up' }).click();
      await page.getByRole('img', { name: /QR code/ }).waitFor();
      await shot(page, 'two-step');
    })(),
  ]);
} finally {
  await browser.close();
  demo.server.kill();
  fresh.server.kill();
}
