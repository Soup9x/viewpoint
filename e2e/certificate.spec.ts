import { expect, test } from '@playwright/test';
import { signIn } from './helpers.ts';

const NAME = 'viewpoint.example.com';
const RECORD = { name: `_acme-challenge.${NAME}`, value: 'made-up-value' };

/** The demo has no certificates, so the server's side of the request is played here. `tests/trusted.test.ts` covers the real one. */
test('an admin requests a certificate step by step, and can stop halfway', async ({ page }) => {
  let state = {
    name: null as string | null, method: 'cloudflare', hasToken: false, working: false, validUntil: null as number | null, renewFrom: null as number | null,
    opened: false, serverAddress: '192.168.1.20', record: null as typeof RECORD | null, problem: null as string | null,
  };
  const sent: unknown[] = [];
  let seen = false;
  await page.route('**/api/trusted-address**', async (route) => {
    const body = route.request().postDataJSON() as { name?: string; method?: string } | null;
    if (route.request().url().endsWith('/check')) {
      if (!seen) return route.fulfill({ status: 409, json: { code: 'not_seen', message: "The record isn't visible on the internet yet." } });
      const now = Date.now();
      state = { ...state, record: null, validUntil: now + 90 * 86_400_000, renewFrom: now + 60 * 86_400_000 };
    } else if (route.request().method() === 'POST') {
      sent.push(body);
      state = { ...state, name: body!.name!, method: body!.method!, record: RECORD };
    }
    return route.fulfill({ json: state });
  });

  await signIn(page, 'admin');
  await page.goto('/#setup');
  await page.getByRole('button', { name: 'Request a certificate' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(NAME);
  await dialog.getByRole('button', { name: 'Next' }).click();
  await expect(dialog.getByLabel('Cloudflare token')).toBeVisible();
  await dialog.getByLabel(/DNS managed/).selectOption('manual');
  await expect(dialog.getByLabel('Cloudflare token')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Send the request' }).click();
  await expect(dialog.getByLabel('Value')).toHaveValue(RECORD.value);
  expect(sent).toEqual([{ name: NAME, method: 'manual' }]);

  // Closing it loses nothing.
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByText('Waiting for you to add a DNS record.')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Continue' }).click();
  await dialog.getByRole('button', { name: 'I added the record' }).click();
  await expect(dialog.getByText("isn't visible on the internet yet")).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Check anyway' })).toBeVisible();
  seen = true;
  await dialog.getByRole('button', { name: 'I added the record' }).click();

  await expect(dialog.locator('[aria-current=step]')).toContainText('Connect your network');
  await dialog.getByText('I don’t, or I’m not sure').click();
  await expect(dialog.getByText(`${NAME}, pointing to 192.168.1.20`).last()).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  state.opened = true;
  await expect(dialog.getByText('All done.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByText(/^Installed until .* Renew it from/)).toBeVisible();
});
