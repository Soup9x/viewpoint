import { expect, test, type Page } from '@playwright/test';
import { signIn, tile } from './helpers.ts';

/** A made-up floor plan: dark lines on white, with a gray table edge around the paper. */
const drawPlan = async (page: Page) => {
  const url = await page.evaluate(() => {
    const c = document.createElement('canvas');
    [c.width, c.height] = [1200, 900];
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#999';
    ctx.fillRect(0, 0, 1200, 900);
    ctx.fillStyle = '#fff';
    ctx.fillRect(100, 90, 1000, 720);
    ctx.lineWidth = 10;
    ctx.strokeRect(120, 110, 960, 680);
    return c.toDataURL('image/png');
  });
  return { name: 'plan.png', mimeType: 'image/png', buffer: Buffer.from(url.split(',')[1]!, 'base64') };
};
const drag = async (page: Page, from: [number, number], to: [number, number]) => {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 5 });
  await page.mouse.up();
};
/** Moves from plan units to the page. */
const onPlan = async (page: Page) => {
  const b = (await page.locator('.plan').boundingBox())!;
  return (x: number, y: number): [number, number] => [b.x + (x / 100) * b.width, b.y + (y / 72) * b.height];
};

test('add a picture of the floor plan, crop it, and staff see it behind the TVs', async ({ page, browser }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await signIn(page, 'admin');
  await page.goto('/#setup');
  try {
    await page.getByRole('button', { name: 'Use a picture' }).click();
    await page.getByLabel('Choose a picture').setInputFiles({ name: 'plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') });
    await expect(page.getByRole('alert')).toContainText('take a screenshot');
    await page.getByLabel('Choose a picture').setInputFiles(await drawPlan(page));
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByLabel('Dark, to match Viewpoint')).toBeChecked();
    for (const [name, dx, dy] of [['top left', 1 / 12, 1 / 10], ['bottom right', -1 / 12, -1 / 10]] as const) {
      const corner = page.getByRole('button', { name: `Crop, ${name} corner` });
      await corner.scrollIntoViewIfNeeded();
      const view = (await page.locator('.crop-view').boundingBox())!;
      const b = (await corner.boundingBox())!;
      const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
      await drag(page, [x, y], [x + dx * view.width, y + dy * view.height]);
    }
    await page.getByRole('button', { name: 'Use this picture' }).click();
    await expect(page.locator('.plan-picture')).toBeVisible();
    await page.getByRole('button', { name: 'Save layout' }).click();
    await expect(page.getByRole('button', { name: 'Edit layout' })).toBeVisible();

    const second = await (await browser.newContext({ viewport: page.viewportSize() })).newPage();
    await signIn(second, 'staff');
    if (info.project.name === 'phone') await second.getByRole('button', { name: 'Map' }).click();
    const picture = second.locator('.plan-picture');
    await expect(picture).toBeVisible();
    // The gray edge is cropped off, and the white paper is now dark.
    const middle = await picture.evaluate(async (el: HTMLImageElement) => {
      await el.decode();
      const c = document.createElement('canvas');
      [c.width, c.height] = [el.naturalWidth, el.naturalHeight];
      const ctx = c.getContext('2d')!;
      ctx.drawImage(el, 0, 0);
      return [ctx.getImageData(c.width / 2, c.height / 2, 1, 1).data[0]!, ctx.getImageData(c.width / 2, 8, 1, 1).data[0]!];
    });
    expect(middle[0]).toBeLessThan(20);
    expect(middle[1]).toBeLessThan(40);
    await second.context().close();
  } finally {
    await page.reload();
    await page.getByRole('button', { name: 'Edit layout' }).click();
    const remove = page.getByRole('button', { name: 'Remove picture' });
    if (await remove.isVisible()) await remove.click();
    await page.getByRole('button', { name: 'Save layout' }).click();
    await expect(page.getByRole('button', { name: 'Edit layout' })).toBeVisible();
  }
  await expect(page.locator('.plan-picture')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('drag to draw a room around a TV, name it, and take it back', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'drawing is for bigger screens');
  await signIn(page, 'admin');
  await page.goto('/#setup');
  await page.getByRole('button', { name: 'Draw it' }).click();
  await expect(page.locator('.tools').getByRole('status')).toContainText('Room: drag across the plan');
  const at = await onPlan(page);
  // Inside the patio, around Patio 2 only.
  await drag(page, at(81, 45), at(99, 61));
  await expect(page.getByLabel('Room name')).toBeFocused();
  await page.keyboard.type('Beer garden');
  await expect(page.locator('.area-grip', { hasText: 'Beer garden' })).toBeVisible();
  await page.locator('.setup-tile', { hasText: 'Patio 2' }).click();
  await expect(page.getByText('Patio 2 is in Beer garden')).toBeVisible();
  await page.locator('.setup-tile', { hasText: 'Patio 1' }).click();
  await expect(page.getByText('Patio 1 is in Patio.')).toBeVisible();

  const undo = page.getByRole('button', { name: 'Undo last edit' });
  await undo.click();
  await expect(page.locator('.area-grip', { hasText: 'New room' })).toBeVisible();
  await undo.click();
  await expect(page.locator('.area-grip')).toHaveCount(4);
  await expect(undo).toBeDisabled();
  await page.locator('.setup-tile', { hasText: 'Patio 2' }).click();
  await expect(page.getByText('Patio 2 is in Patio.')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
});

test('add a TV without leaving the drawing', async ({ page }, info) => {
  test.skip(info.project.name !== 'computer', 'tested once');
  await signIn(page, 'admin');
  await page.goto('/#setup');
  await page.getByRole('button', { name: 'Edit layout' }).click();
  await page.getByRole('button', { name: '+ TV' }).click();
  await page.getByRole('dialog').getByLabel('Name', { exact: true }).fill('Hallway');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.toast')).toContainText('Drag it to where it hangs');
  const added = page.locator('.setup-tile', { hasText: 'Hallway' });
  await expect(added).toBeVisible();
  await page.getByRole('button', { name: 'Save layout' }).click();
  await added.click();
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(added).toHaveCount(0);
  await page.goto('/#tvs');
  await expect(tile(page, 'Bar 1')).toBeVisible();
});

test('remove a TV, a drawing and a room that still has TVs, and undo it', async ({ page }, info) => {
  await signIn(page, 'admin');
  await page.goto('/#setup');
  await page.getByRole('button', { name: 'Edit layout' }).click();
  const tools = page.locator('.tools');
  const remove = tools.getByRole('button', { name: 'Remove', exact: true });
  const undo = page.getByRole('button', { name: 'Undo last edit' });
  const tv = page.locator('.setup-tile', { hasText: 'Patio 2' });
  const rooms = page.locator('.area-grip');
  const shapes = page.locator('.fixture');
  const drawings = await shapes.count();

  await tv.click();
  await remove.click();
  await expect(tv).toHaveCount(0);
  await undo.click();
  await expect(tv).toBeVisible();

  // A tap on the empty floor is enough to select a room, and Remove stays in view down there.
  const floor = page.locator('.area', { hasText: 'Patio' });
  const size = (await floor.boundingBox())!;
  await floor.click({ position: { x: size.width - 6, y: size.height / 2 } });
  await expect(tools.getByLabel('Room name')).toHaveValue('Patio');
  await expect(remove).toBeInViewport({ ratio: 1 });
  await remove.click();
  await expect(rooms).toHaveCount(3);
  await expect(page.locator('.toast')).toContainText('Removed Patio. Its TVs are now in');
  await tv.click();
  await expect(tools).toContainText('Patio 2 is in');
  await undo.click();
  await expect(rooms).toHaveCount(4);

  if (info.project.name !== 'phone') {
    await shapes.first().click();
    await page.keyboard.press('Delete');
    await expect(shapes).toHaveCount(drawings - 1);
    await undo.click();
    await expect(shapes).toHaveCount(drawings);
    // In a text box, the same key only edits the text.
    await shapes.first().click();
    await tools.getByLabel('Label').press('Backspace');
    await expect(shapes).toHaveCount(drawings);
  }

  // The last room stays, and says why.
  for (let left = 4; left > 1; left--) {
    await rooms.first().click();
    await remove.click();
    await expect(rooms).toHaveCount(left - 1);
  }
  await rooms.first().click();
  await expect(remove).toBeDisabled();
  await expect(tools).toContainText('The plan needs at least one room');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(tv).toBeVisible();
});

test('a TV removed from the drawing is only gone after saving and saying yes', async ({ page }, info) => {
  test.skip(info.project.name !== 'computer', 'tested once');
  await signIn(page, 'admin');
  await page.goto('/#setup');
  await page.getByRole('button', { name: 'Edit layout' }).click();
  await page.getByRole('button', { name: '+ TV' }).click();
  await page.getByRole('dialog').getByLabel('Name', { exact: true }).fill('Coat check');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  const added = page.locator('.setup-tile', { hasText: 'Coat check' });
  await added.click();
  await page.keyboard.press('Delete');
  await expect(added).toHaveCount(0);
  const save = page.getByRole('button', { name: 'Save layout' });
  page.once('dialog', (d) => void d.dismiss());
  await save.click();
  await expect(save).toBeVisible();
  page.once('dialog', (d) => { expect(d.message()).toContain('remove Coat check'); void d.accept(); });
  await save.click();
  await expect(page.getByRole('button', { name: 'Edit layout' })).toBeVisible();
  await page.reload();
  await expect(page.locator('.setup-tile', { hasText: 'Patio 2' })).toBeVisible();
  await expect(added).toHaveCount(0);
});
