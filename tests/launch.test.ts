import { beforeEach, expect, test } from 'vitest';
import { start } from './helpers.ts';

/** What launches first: power and inputs, with no channel control. */
let t: Awaited<ReturnType<typeof start>>;
beforeEach(async () => {
  t = await start(0, false);
});

test('several TVs switch input together, and undo puts them back', async () => {
  const b = await t.as('shift');
  const ids = ['bar-1', 'bar-2', 'patio-1'];
  const { status, body } = await b.apply(ids.map((id) => ({ screenId: id, boxId: `${id}-everpass` })));
  expect(status).toBe(200);
  await t.engine.idle();
  for (const id of ids) {
    const s = await b.screen(id);
    expect(s.activeBoxId).toBe(`${id}-everpass`);
    expect(s.tvs[0]!.power).toBe(true);
  }
  await b.call('POST', `/api/undo/${body.batchId}`);
  await t.engine.idle();
  expect((await b.screen('bar-1')).activeBoxId).toBe('bar-1-directv');
  expect((await b.screen('patio-1')).tvs[0]!.power).toBe(false);
});

test('channels are neither shown nor accepted', async () => {
  const b = await t.as('admin');
  const state = await b.state();
  expect(state.channels).toBe(false);
  expect(state.catalog).toEqual({ channels: [], events: [] });
  expect(state.screens.flatMap((s) => s.boxes).filter((x) => x.playing)).toEqual([]);
  expect((await b.apply([{ screenId: 'bar-1', contentId: 'ch:362' }])).status).toBe(403);
});

test('no box is ever contacted, not even by presets or polling', async () => {
  const contacted: string[] = [];
  const reach = t.engine.sim['reach'].bind(t.engine.sim);
  t.engine.sim['reach'] = (id, control) => {
    contacted.push(id);
    return reach(id, control);
  };
  const b = await t.as('manager');
  await b.apply([{ screenId: 'bar-1', boxId: 'bar-1-everpass' }]);
  await b.call('POST', '/api/presets/preset-2/apply', { confirmAudio: true });
  await t.engine.idle();
  await t.engine.poll();
  const tvs = (await b.state()).screens.flatMap((s) => s.tvs.map((x) => x.id));
  expect(contacted.length).toBeGreaterThan(0);
  expect(contacted.filter((id) => !tvs.includes(id))).toEqual([]);
});

test('the drawn layout is saved, and starting over keeps the people', async () => {
  const b = await t.as('admin');
  const { areas, screens, fixtures } = await b.state();
  const wall = { id: 'f1', kind: 'wall', label: '', x: 10, y: 10, w: 1, h: 20 };
  const layout = { areas, screens: screens.map(({ id, areaId, x, y }) => ({ id, areaId, x, y })), fixtures: [...fixtures, wall] };
  expect((await b.call('PUT', '/api/layout', layout)).status).toBe(200);
  expect((await b.state()).fixtures.at(-1)).toEqual(wall);
  expect((await (await t.as('shift')).call('POST', '/api/layout/clear')).status).toBe(403);
  expect((await b.call('POST', '/api/layout/clear')).status).toBe(200);
  const empty = await b.state();
  expect([empty.screens, empty.fixtures, empty.presets]).toEqual([[], [], []]);
  expect(empty.areas).toHaveLength(1);
  // New TVs land next to each other, not on top of each other.
  const tv = { areaId: empty.areas[0]!.id, kind: 'single', houseAudio: false, tvs: [{ name: 'TV', brand: 'LG', control: 'network' }], boxes: [] };
  for (const name of ['One', 'Two']) expect((await b.call('POST', '/api/screens', { ...tv, name })).status).toBe(200);
  const [one, two] = (await b.state()).screens;
  expect(two!.x - one!.x).toBeGreaterThan(11);
  await t.as('manager');
});
