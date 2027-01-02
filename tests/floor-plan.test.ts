import { expect, test } from 'vitest';
import type { Snapshot } from '../src/shared/types.ts';
import { start } from './helpers.ts';

/** Starts like a JPEG, which is all the server looks at. */
const jpeg = (size = 40) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size, 7)]);
const layout = (s: Snapshot) => ({
  areas: s.areas,
  screens: s.screens.map(({ id, areaId, x, y }) => ({ id, areaId, x, y })),
});

test('an admin adds a floor plan picture and staff see it, unless it is only a guide', async () => {
  const t = await start();
  const admin = await t.as('admin');
  const staff = await t.as('staff');
  const fetchPicture = (who: typeof admin, id: string) => t.app.inject({ url: `/api/plan-picture/${id}`, cookies: who.cookies });
  const same = layout(await admin.state());
  expect((await admin.state()).picture).toBeNull();

  const data = jpeg().toString('base64');
  expect((await admin.call('PUT', '/api/layout', { ...same, picture: { shown: true, data } })).status).toBe(200);
  const { id } = (await staff.state()).picture!;
  const res = await fetchPicture(staff, id);
  expect(res.headers['content-type']).toBe('image/jpeg');
  expect(res.rawPayload.equals(jpeg())).toBe(true);
  expect((await fetchPicture(t.browser(), id)).statusCode).toBe(401);

  // Hidden: the server keeps it from people who can't edit the layout.
  await admin.call('PUT', '/api/layout', { ...same, picture: { shown: false } });
  expect((await staff.state()).picture).toBeNull();
  expect((await fetchPicture(staff, id)).statusCode).toBe(404);
  expect((await fetchPicture(admin, id)).statusCode).toBe(200);

  // Saving other changes leaves it alone.
  await admin.call('PUT', '/api/layout', same);
  expect((await admin.state()).picture).toEqual({ id, shown: false });
  await admin.call('PUT', '/api/layout', { ...same, picture: null });
  expect((await admin.state()).picture).toBeNull();
  expect((await fetchPicture(admin, id)).statusCode).toBe(404);
  expect((await admin.call('PUT', '/api/layout', { ...same, picture: { shown: true } })).body.code).toBe('stale');
});

test('only a JPEG of a sensible size from someone who can edit the layout is accepted', async () => {
  const t = await start();
  const admin = await t.as('admin');
  const same = layout(await admin.state());
  const put = async (who: typeof admin, bytes: Buffer) =>
    (await who.call('PUT', '/api/layout', { ...same, picture: { shown: true, data: bytes.toString('base64') } })).status;
  expect(await put(await t.as('staff'), jpeg())).toBe(403);
  expect(await put(admin, Buffer.from('<svg onload="alert(1)">'))).toBe(400);
  expect(await put(admin, jpeg(3.1 * 1024 * 1024))).toBe(400);
  expect(await put(admin, jpeg(5 * 1024 * 1024))).toBe(413);
  expect(await put(admin, jpeg(2.9 * 1024 * 1024))).toBe(200);
});

test('starting with an empty floor plan removes the picture as well', async () => {
  const t = await start();
  const admin = await t.as('admin');
  await admin.call('PUT', '/api/layout', { ...layout(await admin.state()), picture: { shown: true, data: jpeg().toString('base64') } });
  await admin.call('POST', '/api/layout/clear');
  expect((await admin.state()).picture).toBeNull();
  expect(t.db.prepare("SELECT 1 FROM settings WHERE key LIKE 'planPicture%'").all()).toEqual([]);
});

test('saving the layout can remove TVs and their room together, and only for someone who may edit it', async () => {
  const t = await start();
  const admin = await t.as('admin');
  const before = await admin.state();
  const patio = before.screens.filter((s) => s.areaId === 'patio');
  expect(patio.length).toBeGreaterThan(0);
  const next = {
    areas: before.areas.filter((a) => a.id !== 'patio'),
    screens: layout(before).screens.filter((s) => s.areaId !== 'patio'),
    removedScreens: [...patio.map((s) => s.id), 'already-gone'],
  };
  expect((await (await t.as('shift')).call('PUT', '/api/layout', next)).status).toBe(403);
  expect((await admin.state()).screens).toHaveLength(before.screens.length);

  // A save that fails takes nothing away.
  expect((await admin.call('PUT', '/api/layout', { ...next, picture: { shown: true } })).body.code).toBe('stale');
  expect((await admin.state()).screens).toHaveLength(before.screens.length);

  expect((await admin.call('PUT', '/api/layout', next)).status).toBe(200);
  const after = await admin.state();
  expect(after.screens).toHaveLength(before.screens.length - patio.length);
  expect(after.areas.map((a) => a.id)).not.toContain('patio');
  const log = (await admin.call('GET', '/api/log')).body as { what: string }[];
  expect(log.map((l) => l.what)).toContain(`Removed ${patio[0]!.name}`);
});
