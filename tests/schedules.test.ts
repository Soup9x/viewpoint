import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { barDay, momentOf } from '../src/server/schedules.ts';
import type { SchedulePage } from '../src/shared/types.ts';
import { start } from './helpers.ts';

const ZONE = 'America/New_York';
/** A moment on the bar's clock. */
const at = (date: string, time: string) => momentOf(date, time, ZONE);

let t: Awaited<ReturnType<typeof start>>;
let b: Awaited<ReturnType<typeof t.as>>;
beforeEach(async () => {
  t = await start(0, false);
  b = await t.as('manager');
  // A Friday afternoon. Only the clock is faked, so queues and timers still work.
  vi.useFakeTimers({ toFake: ['Date'], now: at('2027-01-08', '15:00') });
  b = await t.as('manager');
});
afterEach(() => vi.useRealTimers());

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const add = async (extra: object) => {
  const { status, body } = await b.call('POST', '/api/schedules', { name: 'Closing', presetId: null, days: EVERY_DAY, time: '23:00', active: true, timeZone: ZONE, ...extra });
  expect(status).toBe(200);
  return body.id as string;
};
const page = async () => (await b.call('GET', '/api/schedules')).body as SchedulePage;
const next = async (id: string) => (await page()).schedules.find((s) => s.id === id)!.next;
const tickAt = async (now: number) => {
  vi.setSystemTime(now);
  t.schedules.tick();
  await t.engine.idle();
  await t.audio.idle();
};
const lit = async () => (await b.state()).screens.flatMap((s) => s.tvs).filter((x) => x.power).length;
const log = async () => ((await b.call('GET', '/api/log')).body as { who: string; what: string }[]).map((r) => `${r.who}: ${r.what}`);

test('clock times follow the time zone, through both clock changes', () => {
  expect(at('2027-01-08', '10:00')).toBe(Date.UTC(2027, 0, 8, 15));
  expect(at('2027-07-08', '10:00')).toBe(Date.UTC(2027, 6, 8, 14));
  // 2:30 doesn't exist on March 14 and happens twice on November 7.
  expect(at('2027-03-14', '02:30')).toBe(Date.UTC(2027, 2, 14, 7, 30));
  expect(at('2027-11-07', '01:30')).toBe(Date.UTC(2027, 10, 7, 5, 30));
  expect(barDay(at('2027-01-09', '04:59'), ZONE)).toBe('2027-01-08');
  expect(barDay(at('2027-01-09', '05:00'), ZONE)).toBe('2027-01-09');
});

test('opening turns TVs on with their inputs, and closing turns every TV off, once', async () => {
  await add({});
  await add({ name: 'Opening', presetId: 'preset-1', time: '10:00' });
  await tickAt(at('2027-01-08', '22:59'));
  expect(await lit()).toBeGreaterThan(0);
  await tickAt(at('2027-01-08', '23:00') + 3000);
  expect(await lit()).toBe(0);
  expect(await log()).toContain('Schedule Closing: Turned every TV off');

  // Someone stays late and turns one back on. The schedule leaves it alone.
  await b.apply([{ screenId: 'bar-1', power: true }]);
  await t.engine.idle();
  await tickAt(at('2027-01-08', '23:01'));
  expect(await lit()).toBe(1);

  await tickAt(at('2027-01-09', '10:00') + 1000);
  expect(await lit()).toBe(20);
  expect((await b.screen('bar-1')).activeBoxId).toBe('bar-1-directv');
});

test("a time after midnight belongs to the night before", async () => {
  const id = await add({ time: '01:30', days: [5] });
  expect(await next(id)).toEqual({ at: at('2027-01-09', '01:30'), date: '2027-01-08', changed: false });
  await tickAt(at('2027-01-08', '23:59'));
  expect(await lit()).toBeGreaterThan(0);
  await tickAt(at('2027-01-09', '01:30'));
  expect(await lit()).toBe(0);
  expect((await next(id))!.date).toBe('2027-01-15');
});

test('a late night moves one closing, and the next night is back to normal', async () => {
  const id = await add({});
  expect((await b.call('POST', `/api/schedules/${id}/once`, { date: '2027-01-08', time: '01:30' })).status).toBe(200);
  expect(await next(id)).toEqual({ at: at('2027-01-09', '01:30'), date: '2027-01-08', changed: true });
  await tickAt(at('2027-01-08', '23:00') + 1000);
  expect(await lit()).toBeGreaterThan(0);
  await tickAt(at('2027-01-09', '01:30'));
  expect(await lit()).toBe(0);
  expect(await next(id)).toEqual({ at: at('2027-01-09', '23:00'), date: '2027-01-09', changed: false });
});

test('nothing runs on a holiday, or when one run is skipped', async () => {
  const id = await add({});
  await b.call('PUT', '/api/special-days/2027-01-08', { name: 'Holiday', closed: true, changes: {} });
  await b.call('POST', `/api/schedules/${id}/once`, { date: '2027-01-09', time: null });
  await tickAt(at('2027-01-08', '23:00'));
  await tickAt(at('2027-01-09', '23:00'));
  expect(await lit()).toBeGreaterThan(0);
  expect((await next(id))!.date).toBe('2027-01-10');
  await b.call('DELETE', '/api/special-days/2027-01-09');
  expect((await page()).specialDays).toEqual([]);
});

test('a special day can run a schedule that is normally off', async () => {
  const id = await add({ days: [1] });
  await b.call('PUT', '/api/special-days/2027-01-08', { name: '', closed: false, changes: { [id]: '20:00' } });
  await tickAt(at('2027-01-08', '20:00'));
  expect(await lit()).toBe(0);
});

test('a short restart catches up, a long one only says so', async () => {
  await add({ name: 'Early', time: '18:00' });
  await tickAt(at('2027-01-08', '18:10'));
  expect(await lit()).toBe(0);
  await b.apply([{ screenId: 'bar-1', power: true }]);
  await t.engine.idle();
  await tickAt(at('2027-01-09', '19:00'));
  expect(await lit()).toBe(1);
  expect((await log())[0]).toContain("Schedule Early didn't run on Saturday");
  await tickAt(at('2027-01-09', '19:01'));
  expect((await log()).filter((l) => l.includes("didn't run"))).toHaveLength(1);
});

test('saving, unpausing or changing the zone never runs a time that has passed', async () => {
  const id = await add({ time: '14:55', active: false });
  const body = { name: 'Closing', presetId: null, days: EVERY_DAY, time: '14:55', active: true };
  expect((await b.call('PUT', `/api/schedules/${id}`, body)).status).toBe(200);
  await tickAt(at('2027-01-08', '15:01'));
  await b.call('PUT', '/api/schedule-time-zone', { timeZone: 'America/Chicago' });
  t.schedules.tick();
  await t.engine.idle();
  expect(await lit()).toBeGreaterThan(0);
  expect((await b.call('POST', `/api/schedules/${id}/once`, { date: '2027-01-08', time: '13:00' })).status).toBe(400);
  expect((await b.call('PUT', '/api/schedule-time-zone', { timeZone: 'Mars/Base' })).status).toBe(400);
});

test('closing also tells infrared TVs that only seem to be off', async () => {
  await b.apply([{ screenId: 'bar-4', power: false }]);
  await t.engine.idle();
  // The real TV is on, which infrared can't tell us.
  t.engine.sim.pressRemotePower('bar-4-tv');
  await add({});
  await tickAt(at('2027-01-08', '23:00'));
  expect(t.engine.sim['tvs'].get('bar-4-tv')!.power).toBe(false);
});

test('only people who cover the whole building can set schedules', async () => {
  const id = await add({ presetId: 'preset-4' });
  const shift = await t.as('shift');
  for (const [method, url] of [['GET', '/api/schedules'], ['POST', '/api/schedules'], ['PUT', `/api/schedules/${id}`], ['DELETE', `/api/schedules/${id}`], ['POST', `/api/schedules/${id}/once`], ['PUT', '/api/special-days/2027-01-08'], ['DELETE', '/api/special-days/2027-01-08'], ['PUT', '/api/schedule-time-zone']] as const) {
    expect((await shift.call(method, url)).status, `${method} ${url}`).toBe(403);
  }
  t.db.prepare('UPDATE users SET grants = ? WHERE username = ?').run('["schedules.edit"]', 'staff');
  expect((await (await t.as('staff')).call('GET', '/api/schedules')).status).toBe(403);

  // Editing the preset would change what the schedule does, so it needs the same access.
  t.db.prepare('UPDATE users SET grants = ? WHERE username = ?').run('["presets.edit"]', 'shift');
  expect((await shift.call('PATCH', '/api/presets/preset-4', { screenIds: ['bar-1'] })).status).toBe(403);
  expect((await shift.call('PATCH', '/api/presets/preset-3', { screenIds: ['bar-1'] })).status).toBe(200);
  expect((await b.call('DELETE', '/api/presets/preset-4')).status).toBe(409);
  await b.call('DELETE', `/api/schedules/${id}`);
  expect((await b.call('DELETE', '/api/presets/preset-4')).status).toBe(200);
});
