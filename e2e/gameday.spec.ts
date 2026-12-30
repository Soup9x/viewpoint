import { expect, test, type Page } from '@playwright/test';

const tile = (page: Page, name: string) => page.locator('.tile').filter({ has: page.locator('.tile-name', { hasText: new RegExp(`^${name}$`) }) });

async function signIn(page: Page, username: string) {
  await page.goto('/');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill('viewpoint-demo');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(tile(page, 'Bar 1')).toBeVisible();
}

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

test('two people see the same thing', async ({ page, browser }) => {
  await signIn(page, 'shift');
  const second = await (await browser.newContext()).newPage();
  await signIn(second, 'manager');
  await tile(page, 'Bar 5').click();
  await page.getByRole('button', { name: 'Turn off' }).click();
  await expect(tile(second, 'Bar 5')).toContainText('Off');
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(tile(second, 'Bar 5')).not.toContainText('Off');
  await second.context().close();
});

test('staff can only change TVs in their room', async ({ page }) => {
  await signIn(page, 'staff');
  await expect(page.getByRole('link', { name: 'Setup' })).toHaveCount(0);
  await tile(page, 'Bar 1').click();
  await expect(page.getByText("your role can't change this TV")).toBeVisible();
  await expect(page.locator('.pick').first()).toBeDisabled();
});

test('the page never scrolls sideways', async ({ page }) => {
  await signIn(page, 'admin');
  for (const hash of ['tvs', 'games', 'presets', 'activity', 'people', 'setup']) {
    await page.goto(`/#${hash}`);
    await expect(page.locator(`.page-${hash}`)).toBeVisible();
    const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(extra, hash).toBeLessThanOrEqual(0);
  }
});

test('an approved tablet offers names and takes a PIN', async ({ page }, info) => {
  test.skip(info.project.name !== 'tablet', 'shared tablets only');
  await signIn(page, 'admin');
  await page.goto('/#setup');
  await page.getByLabel("Approve the device you're using now").fill('Main bar iPad');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText(', this device')).toBeVisible();
  await page.getByRole('button', { name: /Alex Admin/ }).click();
  await page.getByRole('button', { name: 'Switch person' }).click();
  await page.getByRole('button', { name: 'Sam Shift' }).click();
  for (const n of '2468') await page.getByRole('button', { name: n, exact: true }).click();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(tile(page, 'Bar 1')).toBeVisible();
});

test('drag a TV to a new spot and save it', async ({ page }, info) => {
  test.skip(info.project.name !== 'computer', 'dragging is tested once');
  await signIn(page, 'admin');
  await page.goto('/#setup');
  await page.getByRole('button', { name: 'Move things around' }).click();
  const patio = page.locator('.setup-tile', { hasText: 'Patio 2' });
  const from = (await patio.boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + 40);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y - 20, { steps: 5 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Save layout' }).click();
  await expect(page.getByRole('button', { name: 'Move things around' })).toBeVisible();
  await page.reload();
  expect((await patio.boundingBox())!.y).toBeLessThan(from.y - 40);
});
