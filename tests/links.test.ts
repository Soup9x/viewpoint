import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DeviceProblem, NoAnswer, Simulator } from '../src/server/devices.ts';
import type { TvNetwork } from '../src/server/drivers/index.ts';
import { checkGateway, InfraredTv } from '../src/server/drivers/infrared.ts';
import { LanTv } from '../src/server/drivers/lan.ts';
import { Sony } from '../src/server/drivers/sony.ts';
import { Engine } from '../src/server/engine.ts';
import { Vault } from '../src/server/vault.ts';
import type { NearbyTv } from '../src/shared/types.ts';
import { start } from './helpers.ts';
import { fakeSender, fakeSony } from './tvs.ts';

/** Connecting a real TV in Setup and using it like any other. The TV speaks Sony's protocol on this computer. */
const HOST = '192.168.1.50';
const KEY = 'made-up-key';
const vault = new Vault(randomBytes(32));
const NEARBY: NearbyTv = { host: HOST, name: 'Patio', model: 'FW-55TEST', brand: 'sony', controllable: true };
let tv: Awaited<ReturnType<typeof fakeSony>>;
let t: Awaited<ReturnType<typeof start>>;
let sender: Awaited<ReturnType<typeof fakeSender>>;
let network: TvNetwork;
const closed = vi.fn();
beforeEach(async () => {
  closed.mockClear();
  tv = await fakeSony(KEY);
  sender = await fakeSender();
  const sony = (secret: string | null) => new Sony('127.0.0.1', secret ?? '', tv.port);
  network = {
    driver: (link, asleep) => {
      if (link.protocol === 'ir') return new InfraredTv({ ...link, host: '127.0.0.1' }, !asleep, { port: sender.port, starting: 30 });
      const driver = new LanTv(link.host, sony(link.secret), { asleep, step: 5, powerWait: 200, inputWait: 200, wake: async () => {} });
      return Object.assign(driver, { close: closed });
    },
    pair: (_protocol, _host, code) => sony(code).pair(),
    checkGateway: (_host) => checkGateway('127.0.0.1', sender.port),
    find: async (skip) => [NEARBY].filter((n) => !skip.has(n.host)),
  };
  t = await start(0, false, true, network, vault);
});
afterEach(async () => {
  await tv.close();
  await sender.close();
});

const link = { protocol: 'sony', host: HOST, code: KEY };

test('connect a TV, then control it like any other', async () => {
  const admin = await t.as('admin');
  tv.input = 2;
  expect((await admin.call('POST', '/api/tvs/bar-1-tv/link', link)).body).toEqual({ model: 'Sony FW-55TEST', canWake: true });
  // What the TV says replaces what the practice TV was doing.
  expect(await admin.screen('bar-1')).toMatchObject({ activeBoxId: 'bar-1-everpass', tvs: [{ simulated: false, sure: true, online: true }] });
  expect((await admin.state()).simulated).toBe(false);

  const shift = await t.as('shift');
  await shift.apply([{ screenId: 'bar-1', boxId: 'bar-1-directv' }]);
  await t.engine.idle();
  expect(tv.input).toBe(1);
  const { body } = await shift.apply([{ screenId: 'bar-1', power: false }]);
  await t.engine.idle();
  expect(tv.power).toBe(false);
  await shift.call('POST', `/api/undo/${body.batchId}`);
  await t.engine.idle();
  expect(tv.power).toBe(true);
});

test('only people who set up devices can connect one, and only on the local network', async () => {
  const manager = await t.as('manager');
  expect((await manager.call('POST', '/api/tvs/bar-1-tv/link', link)).status).toBe(403);
  expect((await manager.call('GET', '/api/tv-links')).status).toBe(403);
  expect((await manager.call('DELETE', '/api/tvs/bar-1-tv/link')).status).toBe(403);
  const admin = await t.as('admin');
  for (const host of ['8.8.8.8', '127.0.0.1', 'example.com']) {
    expect((await admin.call('POST', '/api/tvs/bar-1-tv/link', { ...link, host })).status, host).toBe(400);
  }
  expect((await admin.call('POST', '/api/tvs/nope/link', link)).status).toBe(404);
  await admin.call('POST', '/api/tvs/bar-1-tv/link', link);
  expect((await admin.call('POST', '/api/tvs/bar-2-tv/link', link)).body.code).toBe('taken');
});

test('searching lists TVs that are not connected yet, for people who set up devices', async () => {
  expect((await (await t.as('manager')).call('POST', '/api/tv-links/search')).status).toBe(403);
  const admin = await t.as('admin');
  expect((await admin.call('POST', '/api/tv-links/search')).body).toEqual([NEARBY]);
  await admin.call('POST', '/api/tvs/bar-1-tv/link', link);
  expect((await admin.call('POST', '/api/tv-links/search')).body).toEqual([]);
  const demo = await start(0, false);
  expect((await (await demo.as('admin')).call('POST', '/api/tv-links/search')).body.code).toBe('demo');
});

test("a TV's key and address stay out of what staff receive", async () => {
  const admin = await t.as('admin');
  await admin.call('POST', '/api/tvs/bar-1-tv/link', link);
  const links = (await admin.call('GET', '/api/tv-links')).body;
  expect(links).toEqual([{ tvId: 'bar-1-tv', protocol: 'sony', host: HOST, output: null, codes: null, model: 'Sony FW-55TEST', canWake: true }]);
  const seen = JSON.stringify([await (await t.as('staff')).state(), (await admin.call('GET', '/api/log')).body]);
  expect(seen).not.toContain(HOST);
  expect(JSON.stringify([seen, links])).not.toContain(KEY);
});

test("a copied database doesn't give away a TV's key, and one restored without its key file says so", async () => {
  const admin = await t.as('admin');
  await admin.call('POST', '/api/tvs/bar-1-tv/link', link);
  const { secret } = t.db.prepare('SELECT secret FROM tv_links').get() as { secret: string };
  expect(secret + Buffer.from(secret, 'base64').toString('latin1')).not.toContain(KEY);
  const before = tv.heard.length;
  const restored = new Engine(t.db, new Simulator(0), { network });
  await restored.poll();
  expect(restored['screens'].get('bar-1')!.error).toBe('Bar 1 needs to be connected again in Setup');
  expect(tv.heard.length).toBe(before);
});

test('failing to connect says why and changes nothing', async () => {
  const admin = await t.as('admin');
  expect((await admin.call('POST', '/api/tvs/bar-1-tv/link', { ...link, code: 'wrong' })).body).toMatchObject({ code: 'tv_problem' });
  network.pair = () => Promise.reject(new NoAnswer());
  expect((await admin.call('POST', '/api/tvs/bar-1-tv/link', link)).body.message).toContain('Nothing answered');
  expect((await admin.call('GET', '/api/tv-links')).body).toEqual([]);
  expect((await admin.screen('bar-1')).tvs[0]!.simulated).toBe(true);
});

test('the demo never reaches the network', async () => {
  const demo = await start(0, false);
  expect((await (await demo.as('admin')).call('POST', '/api/tvs/bar-1-tv/link', link)).body.code).toBe('demo');
});

test('a TV that stops answering is shown as such, and recovers', async () => {
  const admin = await t.as('admin');
  await admin.call('POST', '/api/tvs/bar-1-tv/link', link);
  const driver = t.engine['real'].get('bar-1-tv')!.driver;
  const read = vi.spyOn(driver, 'read').mockRejectedValueOnce(new NoAnswer());
  await t.engine.poll();
  expect((await admin.screen('bar-1')).tvs[0]!.online).toBe(false);
  read.mockRejectedValueOnce(new DeviceProblem('needs to be connected again in Setup'));
  await t.engine.poll();
  expect((await admin.screen('bar-1')).error).toBe('Bar 1 needs to be connected again in Setup');
  await t.engine.poll();
  expect(await admin.screen('bar-1')).toMatchObject({ error: null, tvs: [{ online: true }] });
});

test('a TV that ignores a command is reported long enough to notice', async () => {
  const admin = await t.as('admin');
  await admin.call('POST', '/api/tvs/bar-1-tv/link', link);
  vi.spyOn(t.engine['real'].get('bar-1-tv')!.driver, 'setInput').mockRejectedValueOnce(new DeviceProblem("didn't switch to HDMI 2"));
  await admin.apply([{ screenId: 'bar-1', boxId: 'bar-1-everpass' }]);
  await t.engine.idle();
  await t.engine.poll();
  expect(await admin.screen('bar-1')).toMatchObject({ error: "Bar 1 didn't switch to HDMI 2", activeBoxId: 'bar-1-directv', tvs: [{ online: true }] });
});

test('a TV that leaves the network when turned off reads "Last sent", and undo still works', async () => {
  const admin = await t.as('admin');
  await admin.call('POST', '/api/tvs/bar-1-tv/link', link);
  const { body } = await admin.apply([{ screenId: 'bar-1', power: false }]);
  await t.engine.idle();
  await tv.close();
  await t.engine.poll();
  expect((await admin.screen('bar-1')).tvs[0]).toMatchObject({ power: false, sure: false, online: true });
  expect((await admin.state()).undo?.batchId).toBe(body.batchId);
});

test('practice tools leave real TVs alone, and disconnecting brings practice back', async () => {
  const admin = await t.as('admin');
  await admin.call('POST', '/api/tvs/bar-1-tv/link', link);
  expect((await admin.call('POST', '/api/simulate/bar-1-tv', { action: 'offline' })).status).toBe(404);
  expect((await admin.call('DELETE', '/api/tvs/bar-1-tv/link')).status).toBe(200);
  expect(closed).toHaveBeenCalledTimes(1);
  expect((await admin.screen('bar-1')).tvs[0]!.simulated).toBe(true);
  await admin.apply([{ screenId: 'bar-1', power: false }]);
  await t.engine.idle();
  expect(tv.power).toBe(true);
});

test('connections survive a restart and floor plan edits, and end with the TV', async () => {
  const admin = await t.as('admin');
  await admin.call('POST', '/api/tvs/bar-1-tv/link', link);
  t.engine.reload();
  expect(closed).not.toHaveBeenCalled();
  const again = new Engine(t.db, new Simulator(0), { network, vault });
  expect(again['screens'].get('bar-1')!.tvs[0]).toMatchObject({ simulated: false, sure: false });
  await again.poll();
  expect(again['screens'].get('bar-1')!.tvs[0]).toMatchObject({ sure: true });
  await admin.call('DELETE', '/api/screens/bar-1');
  expect(closed).toHaveBeenCalledTimes(1);
  expect((await admin.call('GET', '/api/tv-links')).body).toEqual([]);
});

// The fake sender really listens on this computer, so the driver is pointed there whatever address was typed.
const infrared = { codes: 'hisense', host: HOST, output: 2, on: true };

test('connect a TV by infrared: commands go out, and nothing is claimed as known', async () => {
  const admin = await t.as('admin');
  expect((await admin.call('POST', '/api/tvs/bar-6-tv/infrared', infrared)).status).toBe(200);
  // It's on, but Viewpoint has no idea which input it shows.
  expect(await admin.screen('bar-6')).toMatchObject({ activeBoxId: null, inputSure: false, tvs: [{ power: true, sure: false, simulated: false, control: 'ir' }] });
  const { body } = await admin.apply([{ screenId: 'bar-6', power: false }]);
  await t.engine.idle();
  await admin.apply([{ screenId: 'bar-6', boxId: 'bar-6-everpass' }]);
  await t.engine.idle();
  expect(sender.sent).toEqual(['1:2 20df4eb1', '1:2 20df8e71', '1:2 20dfbe41']);
  expect(await admin.screen('bar-6')).toMatchObject({ activeBoxId: 'bar-6-everpass', error: null, tvs: [{ power: true, sure: false }] });
  await t.engine.poll();
  expect((await admin.screen('bar-6')).tvs[0]!.sure).toBe(false);
  expect((await admin.call('POST', `/api/undo/${body.batchId}`)).status).toBe(409);
});

test('a dead infrared sender is reported, and the last thing sent stays', async () => {
  const admin = await t.as('admin');
  await admin.call('POST', '/api/tvs/bar-6-tv/infrared', infrared);
  await sender.close();
  await admin.apply([{ screenId: 'bar-6', power: false }]);
  await t.engine.idle();
  expect(await admin.screen('bar-6')).toMatchObject({ error: "Bar 6 wasn't reached, because its infrared sender didn't answer", tvs: [{ power: true }] });
  expect((await admin.call('POST', '/api/tvs/bar-1-tv/infrared', { ...infrared, output: 1 })).body.code).toBe('no_answer');
});

test('infrared setup is checked like the rest', async () => {
  const admin = await t.as('admin');
  expect((await (await t.as('manager')).call('POST', '/api/tvs/bar-6-tv/infrared', infrared)).status).toBe(403);
  for (const bad of [{ host: '8.8.8.8' }, { output: 4 }, { codes: 'toString' }]) {
    expect((await admin.call('POST', '/api/tvs/bar-6-tv/infrared', { ...infrared, ...bad })).status).toBe(400);
  }
  await admin.call('POST', '/api/tvs/bar-6-tv/infrared', infrared);
  expect((await admin.call('POST', '/api/tvs/bar-1-tv/infrared', infrared)).body.code).toBe('taken');
  // Moving to the network replaces infrared, and disconnecting removes whichever there is.
  await admin.call('POST', '/api/tvs/bar-6-tv/link', link);
  expect((await admin.call('GET', '/api/tv-links')).body).toMatchObject([{ tvId: 'bar-6-tv', protocol: 'sony', output: null }]);
  await admin.call('POST', '/api/tvs/bar-6-tv/infrared', infrared);
  expect((await admin.call('GET', '/api/tv-links')).body).toMatchObject([{ protocol: 'ir', output: 2, model: 'Hisense by infrared' }]);
  await admin.call('DELETE', '/api/tvs/bar-6-tv/link');
  expect((await admin.call('GET', '/api/tv-links')).body).toEqual([]);
});
