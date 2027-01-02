import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { codeAt } from '../src/server/two-step.ts';

const PORT = 8125;
// The server makes its own certificate, which this browser has no reason to know.
test.use({ ignoreHTTPSErrors: true });

const codeFor = (key: string, step = 0) => {
  const bits = [...key.replace(/\s/g, '')].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  return codeAt(Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2))), Math.floor(Date.now() / 30_000) + step);
};

test('first setup makes one admin, who adds a role and a person, then requires two-step sign-in', async ({ page, browser }, info) => {
  const server = spawn(process.execPath, ['src/server/main.ts', '--port', String(PORT)], {
    env: { ...process.env, VIEWPOINT_DB: join(mkdtempSync(join(tmpdir(), 'viewpoint-')), 'v.db') },
  });
  try {
    const code = await new Promise<string>((resolve) => {
      let out = '';
      server.stdout.on('data', (chunk) => {
        out += chunk;
        const found = /setup code: (\S+)/.exec(out);
        if (found) resolve(found[1]!);
      });
    });
    await page.goto(`http://localhost:${PORT}`);
    await page.getByLabel('Setup code').fill(code);
    await page.getByLabel('Name of the business').fill('Test bar');
    await page.getByLabel('Your name').fill('Ada Admin');
    await page.getByLabel('Username').fill('ada');
    await page.getByLabel('Password').fill('long-enough-1');
    await page.getByRole('button', { name: 'Create the admin account' }).click();

    await expect(page.getByRole('heading', { name: 'Next, create your roles' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(1);
    await page.getByRole('button', { name: 'Create a role' }).click();
    await page.getByRole('button', { name: 'Shift lead' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Floor lead');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('heading', { name: 'Floor lead' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Next, create your roles' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Add a person' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Sam');
    await page.getByLabel('Username').fill('sam');
    await expect(page.getByRole('dialog').getByLabel('Role')).toHaveValue('');
    await page.getByRole('dialog').getByLabel('Role').selectOption('Floor lead');
    await page.getByLabel('Temporary password').fill('temporary-1');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('.card', { hasText: 'Sam' })).toContainText('Floor lead');
    expect(page.url()).toMatch(/^https:/);

    // The admin turns it on for themself.
    await page.getByRole('button', { name: info.project.name === 'phone' ? 'More' : /^Ada Admin/ }).click();
    await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
    await page.getByRole('button', { name: 'Set up' }).click();
    await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
    await page.getByText("Can't scan it?").click();
    const key = await page.locator('.setup-key').innerText();
    await page.getByLabel('6-digit code').fill(codeFor(key));
    await page.getByRole('button', { name: 'Turn on' }).click();
    await expect(page.locator('.recovery-codes li')).toHaveCount(10);
    const recovery = await page.locator('.recovery-codes li').first().innerText();
    await expect(page.getByRole('button', { name: 'Done' })).toBeDisabled();
    await page.getByLabel('I saved my recovery codes').check();
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.locator('.card', { hasText: 'Ada Admin' })).toContainText('Two-step sign-in on');

    // Then for everyone.
    await page.getByLabel('Everyone', { exact: true }).check();
    await page.locator('.policy').getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Saved who must use two-step sign-in.')).toBeVisible();

    // Someone new is taken through it before they see any TV.
    const theirs = await (await browser.newContext({ ignoreHTTPSErrors: true, viewport: page.viewportSize() })).newPage();
    await theirs.goto(`https://localhost:${PORT}`);
    await theirs.getByLabel('Username').fill('sam');
    await theirs.getByLabel('Password').fill('temporary-1');
    await theirs.getByRole('button', { name: 'Sign in' }).click();
    await theirs.getByLabel('Current password').fill('temporary-1');
    await theirs.getByLabel('New password').fill('sams-own-words');
    await theirs.getByRole('button', { name: 'Save password' }).click();
    await theirs.getByRole('button', { name: 'Set up' }).click();
    await theirs.getByText("Can't scan it?").click();
    await theirs.getByLabel('6-digit code').fill(codeFor(await theirs.locator('.setup-key').innerText()));
    await theirs.getByRole('button', { name: 'Turn on' }).click();
    await theirs.getByLabel('I saved my recovery codes').check();
    await theirs.getByRole('button', { name: 'Done' }).click();
    await expect(theirs.getByRole('heading', { name: 'No TVs yet' })).toBeVisible();

    // The admin comes back, first with a wrong code, then with a recovery code.
    await page.context().clearCookies();
    await page.reload();
    await page.getByLabel('Username').fill('ada');
    await page.getByLabel('Password').fill('long-enough-1');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByLabel('6-digit code').fill('000000');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toContainText("didn't work");
    await page.getByRole('button', { name: 'Use a recovery code instead' }).click();
    await page.getByLabel('Recovery code').fill(recovery);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('.topbar')).toBeVisible();

    // No made-up bar and no pretend TVs: a new one does nothing until it's connected.
    await page.goto(`https://localhost:${PORT}/#setup`);
    await expect(page.getByRole('heading', { name: 'Add your floor plan' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Sample bar' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Add a TV' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Patio');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await page.goto(`https://localhost:${PORT}/#tvs`);
    await expect(page.locator('.banner')).toHaveCount(0);
    await page.locator('.tile', { hasText: 'Patio' }).click();
    await expect(page.locator('.tile', { hasText: 'Patio' })).toContainText('Not connected');
    await expect(page.locator('.dock')).toContainText('This TV isn’t connected yet');
    await expect(page.getByRole('button', { name: 'Turn on' })).toHaveCount(0);
  } finally {
    server.kill();
  }
});
