import { expect, test } from '@playwright/test';
import { signIn, tile } from './helpers.ts';

test('switch the input on several TVs, then undo it', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await signIn(page, 'shift');
  await expect(tile(page, 'Patio 1')).toContainText('Off');
  await expect(tile(page, 'Bar 1')).toContainText('DIRECTV');

  await tile(page, 'Bar 1').click();
  await tile(page, 'Patio 1').click();
  await tile(page, 'Dining 2').click();
  const everpass = page.getByRole('button', { name: /^EverPass/ });
  if (info.project.name !== 'phone') await expect(everpass).toContainText('2 of 3 have it');
  await everpass.click();
  await expect(tile(page, 'Bar 1')).toContainText('EverPass');
  await expect(tile(page, 'Patio 1')).toContainText('EverPass');
  await expect(tile(page, 'Dining 2')).toContainText('DIRECTV');

  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(tile(page, 'Patio 1')).toContainText('Off');
  await expect(tile(page, 'Bar 1')).toContainText('DIRECTV');
  expect(errors).toEqual([]);
});

test('turn a whole room off and on', async ({ page }, info) => {
  await signIn(page, 'shift');
  await page.getByRole('button', { name: info.project.name === 'phone' ? 'All in Dining room' : 'Dining room: all' }).click();
  await expect(page.getByRole('heading', { name: '4 screens' })).toBeVisible();
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(tile(page, 'Dining 4')).not.toContainText('Off');
  await page.getByRole('button', { name: 'Turn off' }).click();
  for (const n of [1, 2, 3, 4]) await expect(tile(page, `Dining ${n}`)).toContainText('Off');
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(tile(page, 'Dining 1')).not.toContainText('Off');
});

test('turning everything off asks about the sound first', async ({ page }) => {
  await signIn(page, 'shift');
  await page.getByRole('button', { name: 'Select all' }).click();
  await page.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByRole('dialog')).toContainText('speakers around the building');
  await page.getByRole('button', { name: 'Leave it' }).click();
  await expect(tile(page, 'Bar 1')).not.toContainText('Off');
});

test('two people see the same thing', async ({ page, browser }) => {
  await signIn(page, 'shift');
  const second = await (await browser.newContext()).newPage();
  await signIn(second, 'manager');
  await tile(page, 'Bar 5').click();
  await page.getByRole('button', { name: 'Turn off' }).click();
  await expect(tile(second, 'Bar 5')).toContainText('Off');
  await expect(page.getByRole('button', { name: 'Turn off' })).toBeDisabled();
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(tile(second, 'Bar 5')).not.toContainText('Off');
  await second.context().close();
});

test('staff can only change TVs in their room', async ({ page }) => {
  await signIn(page, 'staff');
  await expect(page.getByRole('link', { name: 'Setup' })).toHaveCount(0);
  await tile(page, 'Bar 1').click();
  await expect(page.getByText("your role can't change this TV")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Turn off' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Done' }).click();
  await tile(page, 'Dining 1').click();
  await expect(page.getByRole('button', { name: 'Turn off' })).toBeDisabled();
  await expect(page.getByRole('button', { name: /^EverPass/ })).toBeEnabled();
});

test('the page never scrolls sideways', async ({ page }) => {
  await signIn(page, 'admin');
  for (const hash of ['tvs', 'presets', 'activity', 'people', 'setup']) {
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
  await page.getByRole('button', { name: 'Edit layout' }).click();
  const patio = page.locator('.setup-tile', { hasText: 'Patio 2' });
  const from = (await patio.boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + 40);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y - 20, { steps: 5 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Save layout' }).click();
  await expect(page.getByRole('button', { name: 'Edit layout' })).toBeVisible();
  await page.reload();
  expect((await patio.boundingBox())!.y).toBeLessThan(from.y - 40);
});

test('draw the bar, and everyone sees it', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'drawing is for bigger screens');
  await signIn(page, 'admin');
  await page.goto('/#setup');
  await page.getByRole('button', { name: 'Edit layout' }).click();
  await page.getByRole('button', { name: '+ Round table' }).click();
  const plan = (await page.locator('.plan').boundingBox())!;
  await page.mouse.click(plan.x + plan.width / 2, plan.y + plan.height / 2);
  await page.getByLabel('Label').fill('VIP');
  const shape = page.locator('.fixture', { hasText: 'VIP' });
  const from = (await shape.boundingBox())!;
  await page.mouse.move(from.x + 10, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y + 10, { steps: 4 });
  await page.mouse.up();
  const handle = (await page.getByRole('button', { name: 'Resize' }).boundingBox())!;
  await page.mouse.move(handle.x + 15, handle.y + 15);
  await page.mouse.down();
  await page.mouse.move(handle.x + 55, handle.y + 45, { steps: 4 });
  await page.mouse.up();
  const to = (await shape.boundingBox())!;
  expect(to.x).toBeGreaterThan(from.x + 60);
  expect(to.width).toBeGreaterThan(from.width + 20);
  await page.getByRole('button', { name: 'Save layout' }).click();
  await page.goto('/#tvs');
  await expect(page.locator('.page-tvs .fixture', { hasText: 'VIP' })).toBeVisible();
  await page.goto('/#setup');
  await page.getByRole('button', { name: 'Edit layout' }).click();
  await shape.click();
  await page.locator('.tools').getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('button', { name: 'Save layout' }).click();
  await expect(shape).toHaveCount(0);
});

test('on a phone, tap a TV on the overhead map', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phones only');
  await signIn(page, 'shift');
  await page.getByRole('button', { name: 'Map' }).click();
  await tile(page, 'Game room 3').click();
  await expect(page.getByRole('heading', { name: 'Game room 3' })).toBeVisible();
});
