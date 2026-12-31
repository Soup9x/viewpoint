import { beforeEach, expect, test, vi } from 'vitest';
import { Simulator } from '../src/server/devices.ts';
import { Engine } from '../src/server/engine.ts';
import { start } from './helpers.ts';

/** TVs take a moment to answer, so people act, and admins edit, while a command is still on its way. */
let t: Awaited<ReturnType<typeof start>>;
beforeEach(async () => {
  t = await start(20, false);
});

test('undo works even before the TV has answered', async () => {
  const b = await t.as('shift');
  const { body } = await b.apply([{ screenId: 'bar-1', power: false }]);
  expect((await b.screen('bar-1')).busy).toBe(true);
  expect((await b.call('POST', `/api/undo/${body.batchId}`)).status).toBe(200);
  await t.engine.idle();
  expect((await b.screen('bar-1')).tvs[0]!.power).toBe(true);
});

test('undo goes back to the change before it, even when both were quick', async () => {
  const b = await t.as('shift');
  await b.apply([{ screenId: 'bar-1', boxId: 'bar-1-everpass' }]);
  const { body } = await b.apply([{ screenId: 'bar-1', boxId: 'bar-1-roku' }]);
  await b.call('POST', `/api/undo/${body.batchId}`);
  await t.engine.idle();
  expect((await b.screen('bar-1')).activeBoxId).toBe('bar-1-everpass');
});

test('switching the input of a TV that is turning off turns it back on', async () => {
  const b = await t.as('shift');
  await b.apply([{ screenId: 'bar-1', power: false }]);
  await b.apply([{ screenId: 'bar-1', boxId: 'bar-1-everpass' }]);
  await t.engine.idle();
  const s = await b.screen('bar-1');
  expect(s.tvs[0]!.power).toBe(true);
  expect(s.activeBoxId).toBe('bar-1-everpass');
});

test('a preset wins over a change that is still on its way', async () => {
  const b = await t.as('manager');
  const { body } = await b.call('POST', '/api/presets', { name: 'Now', screenIds: ['bar-1'] });
  await b.apply([{ screenId: 'bar-1', power: false }]);
  await b.call('POST', `/api/presets/${body.id}/apply`);
  await t.engine.idle();
  expect((await b.screen('bar-1')).tvs[0]!.power).toBe(true);
});

test('editing the floor plan does not lose a command that is on its way', async () => {
  const b = await t.as('shift');
  // Bar 4 is infrared: it can't report back, so a lost "Last sent" would stay wrong.
  await b.apply([{ screenId: 'bar-4', boxId: 'bar-4-everpass' }]);
  t.engine.reload();
  expect((await b.screen('bar-4')).busy).toBe(true);
  await t.engine.idle();
  expect(await b.screen('bar-4')).toMatchObject({ busy: false, activeBoxId: 'bar-4-everpass' });
  const again = new Engine(t.db, new Simulator(0));
  expect(again.capturePreset(['bar-4'])[0]!.boxId).toBe('bar-4-everpass');
});

test('editing the floor plan does not hide a TV that is not answering', async () => {
  const b = await t.as('shift');
  t.engine.sim.setOffline('bar-1-tv', true);
  await b.apply([{ screenId: 'bar-1', power: false }]);
  await t.engine.idle();
  t.engine.reload();
  const s = await b.screen('bar-1');
  expect(s.tvs[0]!.online).toBe(false);
  expect(s.error).toContain('No answer');
});

test('a removed TV is not contacted by a command that was still waiting', async () => {
  const b = await t.as('admin');
  await b.apply([{ screenId: 'bar-1', power: false }]);
  await b.apply([{ screenId: 'bar-1', boxId: 'bar-1-everpass' }]);
  expect((await b.call('DELETE', '/api/screens/bar-1')).status).toBe(200);
  await new Promise((r) => setTimeout(r, 5));
  const contacted: string[] = [];
  const reach = t.engine.sim['reach'].bind(t.engine.sim);
  t.engine.sim['reach'] = (id, control) => {
    contacted.push(id);
    return reach(id, control);
  };
  await new Promise((r) => setTimeout(r, 200));
  // Only the command already under way may finish: its one reading back.
  expect(contacted.length).toBeLessThanOrEqual(1);
});

test('one silent TV in a group does not stop another with the same name', async () => {
  const b = await t.as('shift');
  t.db.exec("UPDATE tvs SET name = 'TV' WHERE screen_id = 'big-four'");
  t.engine.reload();
  t.engine.sim.setOffline('big-four-tv1', true);
  const input = vi.spyOn(t.engine['screens'].get('big-four')!.tvs[1]!.driver, 'setInput');
  await b.apply([{ screenId: 'big-four', power: true, boxId: 'big-four-everpass' }], true);
  await t.engine.idle();
  expect(input).toHaveBeenCalled();
});

test('a TV still takes commands after one could not be saved', async () => {
  const b = await t.as('shift');
  vi.spyOn(console, 'error').mockImplementationOnce(() => {});
  const save = vi.spyOn(t.engine as unknown as { save: () => void }, 'save').mockImplementationOnce(() => {
    throw new Error('disk full');
  });
  await b.apply([{ screenId: 'bar-1', power: false }]);
  await t.engine.idle().catch(() => {});
  expect((await b.screen('bar-1')).busy).toBe(false);
  await b.apply([{ screenId: 'bar-1', power: true }]);
  await t.engine.idle().catch(() => {});
  expect((await b.screen('bar-1')).tvs[0]!.power).toBe(true);
  expect(save).toHaveBeenCalledTimes(2);
});
