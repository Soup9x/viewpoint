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
/** A made-up floor plan on a wooden table, so no real one ever ends up here. */
const samplePlan = (page) => page.evaluate(() => {
  const c = document.createElement('canvas');
  [c.width, c.height] = [1400, 1050];
  const x = c.getContext('2d');
  const line = (...p) => { x.beginPath(); x.moveTo(p[0], p[1]); x.lineTo(p[2], p[3]); x.stroke(); };
  x.fillStyle = '#8a6f55'; x.fillRect(0, 0, 1400, 1050);
  x.fillStyle = '#fbfaf6'; x.fillRect(90, 60, 1220, 920);
  x.strokeStyle = x.fillStyle = '#222'; x.lineWidth = 9; x.strokeRect(140, 110, 1120, 820);
  for (const p of [[830, 110, 830, 430], [830, 560, 830, 930], [140, 540, 560, 540], [700, 540, 1260, 540]]) line(...p);
  x.lineWidth = 3; x.strokeRect(350, 300, 330, 45);
  for (const at of [220, 400, 580]) x.strokeRect(at, 700, 90, 70);
  for (const at of [930, 1050, 1170]) { x.beginPath(); x.arc(at, 740, 35, 0, 7); x.stroke(); }
  x.font = '28px sans-serif'; x.fillText('BAR', 485, 333); x.fillText('DINING', 200, 890); x.fillText('PATIO', 1000, 890);
  return c.toDataURL('image/png').split(',')[1];
});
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
      await page.getByRole('button', { name: '+ Picture' }).click();
      await page.getByLabel('Choose a picture').setInputFiles({ name: 'plan.png', mimeType: 'image/png', buffer: Buffer.from(await samplePlan(page), 'base64') });
      const view = await page.locator('.crop-view').boundingBox();
      for (const [corner, x, y] of [['top left', 0.09, 0.095], ['bottom right', 0.91, 0.895]]) {
        const from = await page.getByRole('button', { name: `Crop, ${corner} corner` }).boundingBox();
        await page.mouse.move(from.x + 17, from.y + 17);
        await page.mouse.down();
        await page.mouse.move(view.x + x * view.width, view.y + y * view.height, { steps: 4 });
        await page.mouse.up();
      }
      await shot(page, 'floor-plan-picture');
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
