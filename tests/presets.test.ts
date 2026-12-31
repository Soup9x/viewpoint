import { beforeEach, expect, test } from 'vitest';
import type { LiveState } from '../src/shared/types.ts';
import { start } from './helpers.ts';

let t: Awaited<ReturnType<typeof start>>;
let b: Awaited<ReturnType<typeof t.as>>;
beforeEach(async () => {
  t = await start(0, false);
  await t.audio.poll();
  b = await t.as('manager');
});
const idle = async () => { await t.engine.idle(); await t.audio.idle(); };
const zone = async (id: string) => ((await b.state()) as LiveState).audio.find((z) => z.id === id)!.state!;
const SOUND = [{ zoneId: 'sound-bar', volume: 60, muted: false }, { zoneId: 'sound-patio', volume: 10, muted: true }];
const save = async (body: object) => (await b.call('POST', '/api/presets', { name: 'Game day', screenIds: ['bar-1'], sound: SOUND, ...body })).body.id as string;
const use = async (id: string, who = b) => {
  const res = await who.call('POST', `/api/presets/${id}/apply`, { confirmAudio: true });
  await idle();
  return res;
};

test('one tap sets TVs, volume and mutes, and undo puts all of it back', async () => {
  const id = await save({});
  await b.apply([{ screenId: 'bar-1', power: false }]);
  await idle();
  const { body } = await use(id);
  expect((await b.screen('bar-1')).tvs[0]!.power).toBe(true);
  expect(await zone('sound-bar')).toEqual({ volume: 60, muted: false, playing: true });
  expect(await zone('sound-patio')).toEqual({ volume: 10, muted: true, playing: true });
  expect(await zone('sound-dining')).toMatchObject({ volume: 35 });
  expect((await b.call('POST', `/api/undo/${body.batchId}`)).status).toBe(200);
  await idle();
  expect((await b.screen('bar-1')).tvs[0]!.power).toBe(false);
  expect(await zone('sound-bar')).toMatchObject({ volume: 35, muted: false });
  expect(await zone('sound-patio')).toMatchObject({ volume: 35, muted: false });
});

test('a preset can be sound only, and undo spares speakers someone changed since', async () => {
  const id = await save({ screenIds: [] });
  const { body } = await use(id);
  await (await t.as('shift')).call('POST', '/api/audio/zones/sound-bar/set', { volume: 50 });
  const undo = await b.call('POST', `/api/undo/${body.batchId}`);
  await idle();
  expect(undo.body).toMatchObject({ applied: 1, skipped: [{ screen: 'Main bar speakers' }] });
  expect(await zone('sound-bar')).toMatchObject({ volume: 50 });
  expect(await zone('sound-patio')).toMatchObject({ volume: 35, muted: false });
});

test('nothing sounds different until someone agrees to the sound warning', async () => {
  const id = await save({ screenIds: ['big-four'] });
  expect((await b.call('POST', `/api/presets/${id}/apply`)).body.code).toBe('confirm_audio');
  await idle();
  expect(await zone('sound-bar')).toMatchObject({ volume: 35 });
});

test('the server leaves out speakers a person may not change', async () => {
  const id = await save({});
  t.db.prepare('UPDATE users SET denies = ? WHERE username = ?').run('["audio.control"]', 'shift');
  const res = await use(id, await t.as('shift'));
  expect(res.body.skipped.map((s: { screen: string }) => s.screen)).toEqual(['Main bar speakers', 'Patio speakers']);
  expect(await zone('sound-bar')).toMatchObject({ volume: 35 });
});

test('presets check their speakers, and a removed one is dropped', async () => {
  expect((await b.call('POST', '/api/presets', { name: 'X', screenIds: [], sound: [] })).status).toBe(400);
  expect((await b.call('POST', '/api/presets', { name: 'X', screenIds: ['bar-1'], sound: [{ zoneId: 'nope', volume: 1, muted: false }] })).status).toBe(400);
  const id = await save({});
  await (await t.as('admin')).call('DELETE', '/api/audio/zones/sound-bar');
  expect((await use(id)).status).toBe(200);
  expect((await b.call('PATCH', `/api/presets/${id}`, { name: 'Renamed' })).status).toBe(200);
  const preset = (await b.state()).presets.find((p) => p.id === id)!;
  expect(preset).toMatchObject({ name: 'Renamed', sound: [SOUND[1]] });
  expect(preset.items).toHaveLength(1);
});
