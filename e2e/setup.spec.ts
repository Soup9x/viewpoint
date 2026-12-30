import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const PORT = 8125;

test('first setup makes one admin, who adds a role and a person', async ({ page }) => {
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
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('heading', { name: 'Floor lead' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Next, create your roles' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Add a person' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Sam');
    await page.getByLabel('Username').fill('sam');
    await expect(page.getByLabel('Role')).toHaveValue('');
    await page.getByLabel('Role').selectOption('Floor lead');
    await page.getByLabel('Temporary password').fill('temporary-1');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('.card', { hasText: 'Sam' })).toContainText('Floor lead');
  } finally {
    server.kill();
  }
});
