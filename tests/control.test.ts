import { beforeEach, expect, test } from 'vitest';
import { start } from './helpers.ts';

let t: Awaited<ReturnType<typeof start>>;
beforeEach(async () => {
  t = await start();
});

test('the demo bar has 20 TVs', async () => {
  const admin = await t.as('admin');
  const { screens } = await admin.state();
  expect(screens.flatMap((s) => s.tvs)).toHaveLength(20);
  expect(screens.filter((s) => s.kind === 'group')).toHaveLength(1);
});

test('one tap switches the input and tunes the box together', async () => {
  const b = await t.as('shift');
  const event = (await b.state()).catalog.events.find((e) => e.live)!;
  expect((await b.apply([{ screenId: 'bar-1', contentId: event.id }])).status).toBe(200);
  await t.engine.idle();
  const s = await b.screen('bar-1');
  expect(s.activeBoxId).toBe('bar-1-everpass');
  expect(s.boxes.find((x) => x.kind === 'everpass')!.playing!.title).toBe(event.title);
  expect(s.error).toBeNull();
});

test('picking a game for an off TV turns it on', async () => {
  const b = await t.as('shift');
  await b.apply([{ screenId: 'patio-1', contentId: 'ch:219' }]);
  await t.engine.idle();
  expect((await b.screen('patio-1')).tvs[0]!.power).toBe(true);
});

test('undo puts every screen back, including power', async () => {
  const b = await t.as('shift');
  const before = (await b.state()).screens;
  const { body } = await b.apply([
    { screenId: 'patio-1', contentId: 'ch:219' },
    { screenId: 'bar-2', contentId: 'ch:202' },
  ]);
  await t.engine.idle();
  expect((await b.call('POST', `/api/undo/${body.batchId}`)).status).toBe(200);
  await t.engine.idle();
  const after = (await b.state()).screens;
  for (const id of ['patio-1', 'bar-2']) {
    const a = after.find((s) => s.id === id)!;
    const z = before.find((s) => s.id === id)!;
    expect(a.tvs[0]!.power).toBe(z.tvs[0]!.power);
    expect(a.activeBoxId).toBe(z.activeBoxId);
  }
  expect(after.find((s) => s.id === 'bar-2')!.boxes[0]!.playing!.contentId).toBe('ch:219');
});

test("undo leaves a screen alone when someone else changed it since", async () => {
  const a = await t.as('shift');
  const b = await t.as('manager');
  const { body } = await a.apply([{ screenId: 'bar-1', contentId: 'ch:202' }]);
  await b.apply([{ screenId: 'bar-1', contentId: 'ch:362' }]);
  const undo = await a.call('POST', `/api/undo/${body.batchId}`);
  expect(undo.status).toBe(409);
  await t.engine.idle();
  expect((await a.screen('bar-1')).boxes[0]!.playing!.contentId).toBe('ch:362');
});

test("nobody can undo another person's change", async () => {
  const a = await t.as('shift');
  const b = await t.as('manager');
  const { body } = await a.apply([{ screenId: 'bar-1', contentId: 'ch:202' }]);
  expect((await b.call('POST', `/api/undo/${body.batchId}`)).status).toBe(409);
});

test('the shared group asks before changing what the building hears', async () => {
  const b = await t.as('shift');
  const change = [{ screenId: 'big-four', contentId: 'ch:219' }];
  const first = await b.apply(change);
  expect(first).toMatchObject({ status: 409, body: { code: 'confirm_audio' } });
  await t.engine.idle();
  expect((await b.screen('big-four')).boxes[0]!.playing!.contentId).toBe('ch:206');
  expect((await b.apply(change, true)).status).toBe(200);
});

test('one shared TV can be turned off on its own, and rejoins the current source', async () => {
  const b = await t.as('shift');
  await b.apply([{ screenId: 'big-four', tvIds: ['big-four-tv2'], power: false }], true);
  await t.engine.idle();
  expect((await b.screen('big-four')).tvs.map((x) => x.power)).toEqual([true, false, true, true]);
  const event = (await b.state()).catalog.events.find((e) => e.live)!;
  await b.apply([{ screenId: 'big-four', contentId: event.id }], true);
  await b.apply([{ screenId: 'big-four', tvIds: ['big-four-tv2'], power: true }]);
  // Leave only the TV that was off, so the group's source comes from it.
  await b.apply([{ screenId: 'big-four', tvIds: ['big-four-tv1', 'big-four-tv3', 'big-four-tv4'], power: false }], true);
  await t.engine.idle();
  expect((await b.screen('big-four')).activeBoxId).toBe('big-four-everpass');
});

test('a silent network TV shows an error instead of a guess', async () => {
  const b = await t.as('shift');
  t.engine.sim.setOffline('bar-1-tv', true);
  await b.apply([{ screenId: 'bar-1', power: false }]);
  await t.engine.idle();
  const s = await b.screen('bar-1');
  expect(s.tvs[0]).toMatchObject({ power: true, online: false });
  expect(s.error).toContain('No answer');
  t.engine.sim.setOffline('bar-1-tv', false);
  await t.engine.poll();
  expect((await b.screen('bar-1')).error).toBeNull();
});

test('IR devices are always marked as last sent', async () => {
  const b = await t.as('shift');
  await b.apply([{ screenId: 'bar-4', contentId: 'ch:202' }]);
  await t.engine.idle();
  const s = await b.screen('bar-4');
  expect(s.tvs[0]!.sure).toBe(false);
  expect(s.inputSure).toBe(false);
});

test('using the physical remote shows up on a TV that can report back', async () => {
  const b = await t.as('shift');
  t.engine.sim.pressRemotePower('bar-1-tv');
  await t.engine.poll();
  expect((await b.screen('bar-1')).tvs[0]!.power).toBe(false);
});

test('a preset sets every TV, and closing turns them all off', async () => {
  const b = await t.as('manager');
  expect((await b.call('POST', '/api/presets/preset-4/apply')).body.code).toBe('confirm_audio');
  const res = await b.call('POST', '/api/presets/preset-4/apply', { confirmAudio: true });
  expect(res.body.skipped).toEqual([]);
  await t.engine.idle();
  expect((await b.state()).screens.flatMap((s) => s.tvs).filter((x) => x.power)).toEqual([]);
});

test('a saved preset brings the picture back', async () => {
  const b = await t.as('manager');
  const { body } = await b.call('POST', '/api/presets', { name: 'Tuesday', screenIds: ['bar-1', 'bar-2'] });
  await b.apply([{ screenId: 'bar-1', contentId: 'ch:362' }, { screenId: 'bar-2', power: false }]);
  await t.engine.idle();
  await b.call('POST', `/api/presets/${body.id}/apply`);
  await t.engine.idle();
  expect((await b.screen('bar-1')).boxes[0]!.playing!.contentId).toBe('ch:206');
  expect((await b.screen('bar-2')).tvs[0]!.power).toBe(true);
});

test("content only goes to a box that can play it", async () => {
  const b = await t.as('shift');
  const event = (await b.state()).catalog.events.find((e) => e.live)!;
  expect((await b.apply([{ screenId: 'dining-2', contentId: event.id }])).status).toBe(403);
  expect((await b.apply([{ screenId: 'bar-1', contentId: 'ch:99999' }])).status).toBe(403);
});

test('the last known state survives a restart', async () => {
  const { Engine } = await import('../src/server/engine.ts');
  const { Simulator } = await import('../src/server/devices.ts');
  const b = await t.as('shift');
  await b.apply([{ screenId: 'bar-1', contentId: 'ch:362' }]);
  await t.engine.idle();
  const again = new Engine(t.db, new Simulator(0), { channels: true });
  expect(again.capturePreset(['bar-1'])[0]!.contentId).toBe('ch:362');
});
