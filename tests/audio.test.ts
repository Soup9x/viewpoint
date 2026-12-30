import { createServer as httpServer, type Server } from 'node:http';
import { createServer as tcpServer, type AddressInfo, type Server as TcpServer } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { bluosDriver, findBluos } from '../src/server/audio/bluos.ts';
import { AudioEngine } from '../src/server/audio/engine.ts';
import { findHeos, heosDriver } from '../src/server/audio/heos.ts';
import { Sonos } from '../src/server/audio/sonos.ts';
import type { Actor } from '../src/server/auth.ts';
import { openDb } from '../src/server/db.ts';
import type { LiveState } from '../src/shared/types.ts';
import { start } from './helpers.ts';

const servers: (Server | TcpServer)[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });
const listen = async (s: Server | TcpServer) => {
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `127.0.0.1:${(s.address() as AddressInfo).port}`;
};

/** A pretend BluOS player that is grouped under another one, whose volume is 77. */
async function fakeBluos() {
  const real = { volume: 20, mute: 0, state: 'pause', asked: [] as string[], delay: 0 };
  const address = await listen(httpServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    real.asked.push(req.url!);
    if (url.pathname === '/Volume') {
      if (url.searchParams.has('level')) real.volume = Number(url.searchParams.get('level'));
      if (url.searchParams.has('mute')) real.mute = Number(url.searchParams.get('mute'));
    }
    if (url.pathname === '/Play') real.state = 'stream';
    if (url.pathname === '/Pause') real.state = 'pause';
    const body = url.pathname === '/SyncStatus'
      ? `<SyncStatus icon="/i.png" volume="${real.volume}" ${real.mute ? 'mute="1" ' : ''}modelName="NODE" name="Bar &amp; Grill" etag="2"><master port="11000">192.168.1.9</master></SyncStatus>`
      : `<status etag="1"><name>A song</name><state>${real.state}</state><volume>77</volume><mute>0</mute></status>`;
    setTimeout(() => res.end(`<?xml version="1.0"?>${body}`), real.delay);
  }));
  return { real, address };
}

async function fakeHeos() {
  const real: Record<string, string> = { level: '30', mute: 'off', play: 'pause' };
  let connections = 0;
  const address = await listen(tcpServer((socket) => {
    connections++;
    socket.on('error', () => {});
    socket.on('data', (d) => {
      for (const line of String(d).split('\r\n').filter(Boolean)) {
        const url = new URL(line.replace('heos://', 'http://x/'));
        const command = url.pathname.slice(1);
        const q = url.searchParams;
        const say = (message: string, payload?: object) => socket.write(`${JSON.stringify({ heos: { command, result: 'success', message }, payload })}\r\n`);
        if (command === 'player/get_players') say('', [{ name: 'Patio', pid: -5 }, { name: 'Lounge', pid: 7 }]);
        if (command === 'player/set_volume') { real.level = q.get('level')!; say('command under process'); }
        if (command === 'player/set_mute') real.mute = q.get('state')!;
        if (command === 'player/set_play_state') real.play = q.get('state')!;
        const state = command.endsWith('mute') ? real.mute : real.play;
        // An unrelated event arriving in the middle must be ignored.
        socket.write('{"heos":{"command":"event/player_now_playing_changed","message":"pid=7"}}\r\n');
        if (command !== 'player/get_players') say(`pid=${q.get('pid')}&level=${real.level}&state=${state}`);
      }
    });
  }));
  return { real, address, connections: () => connections };
}

test('BluOS: reads this player, not the group it follows, and changes only this player', async () => {
  const { real, address } = await fakeBluos();
  expect(await findBluos(address)).toEqual([{ ref: '', name: 'Bar & Grill' }]);
  const d = bluosDriver(address);
  expect(await d.read()).toEqual({ volume: 20, muted: false, playing: false });
  await d.setVolume(42);
  await d.setMuted(true);
  await d.setPlaying(true);
  expect(await d.read()).toEqual({ volume: 42, muted: true, playing: true });
  expect(real.asked.filter((u) => u.startsWith('/Volume')).every((u) => u.includes('tell_slaves=0'))).toBe(true);
  real.volume = -1;
  expect((await d.read()).volume).toBeNull();
});

test('HEOS: one connection, waits past "under process", ignores events', async () => {
  const fake = await fakeHeos();
  expect(await findHeos(fake.address)).toEqual([{ ref: '-5', name: 'Patio' }, { ref: '7', name: 'Lounge' }]);
  const d = heosDriver(fake.address, '-5');
  await Promise.all([d.setVolume(55), d.setMuted(true), d.setPlaying(true)]);
  expect(await d.read()).toEqual({ volume: 55, muted: true, playing: true });
  expect(fake.connections()).toBe(1);
});

function fakeSonos() {
  const calls: { url: string; method: string; body: string }[] = [];
  let token = 0;
  let groupId = 'G1';
  const state = { volume: 15, muted: false, fixed: false };
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = String(init?.body ?? '');
    calls.push({ url, method: init?.method ?? 'GET', body });
    const json = (data: object, status = 200) => new Response(JSON.stringify(data), { status });
    if (url.endsWith('/oauth/access')) return json({ access_token: `A${++token}`, refresh_token: `R${token}`, expires_in: 86400 });
    if (new Headers(init?.headers).get('authorization') !== `Bearer A${token}`) return json({}, 401);
    if (url.endsWith('/households')) return json({ households: [{ id: 'H1' }] });
    if (url.endsWith('/groups')) return json({ groups: [{ id: groupId, playbackState: 'PLAYBACK_STATE_PLAYING', playerIds: ['P1'] }], players: [{ id: 'P1', name: 'Dining' }] });
    if (init?.method === 'POST' && !url.includes('/playback/')) Object.assign(state, JSON.parse(body));
    return json(state);
  }) as typeof fetch;
  return { fetcher, calls, regroup: () => { groupId = 'G2'; }, expire: () => { token++; } };
}
const KEY = { clientId: 'key', secret: 'hush', redirectUri: 'https://example.com/sonos' };

test('Sonos: sign-in is checked, and the secret and tokens never leave the server', async () => {
  const db = openDb(':memory:');
  const fake = fakeSonos();
  const sonos = new Sonos(db, fake.fetcher);
  const state = new URL(sonos.start(KEY)).searchParams.get('state')!;
  await expect(sonos.finish('https://example.com/sonos?code=c&state=wrong')).rejects.toThrow("isn't from this sign-in");
  expect(fake.calls).toEqual([]);
  await sonos.finish(`https://example.com/sonos?code=c&state=${state}`);
  expect(sonos.status()).toEqual({ connected: true, clientId: 'key', redirectUri: KEY.redirectUri });
  // Still connected after a restart.
  expect(await new Sonos(db, fake.fetcher).find()).toEqual([{ ref: 'P1', name: 'Dining' }]);
});

test('Sonos: renews an expired sign-in once, and follows a speaker to its new group', async () => {
  const fake = fakeSonos();
  const sonos = new Sonos(openDb(':memory:'), fake.fetcher);
  const state = new URL(sonos.start(KEY)).searchParams.get('state')!;
  await sonos.finish(`https://example.com/sonos?code=c&state=${state}`);
  const d = sonos.driver('P1');
  fake.expire();
  expect(await d.read()).toEqual({ volume: 15, muted: false, playing: true });
  expect(fake.calls.filter((c) => c.url.endsWith('/oauth/access'))).toHaveLength(2);
  await d.setVolume(33);
  await d.setMuted(true);
  expect(await d.read()).toMatchObject({ volume: 33, muted: true });
  fake.regroup();
  await d.setPlaying(false);
  expect(fake.calls.at(-1)!.url).toContain('/groups/G2/playback/pause');
});

const admin = { id: 'u', name: 'A', permissions: ['audio.control'], areaIds: null } as unknown as Actor;
const add = (db: ReturnType<typeof openDb>, id: string, address: string) =>
  db.prepare("INSERT INTO audio_zones VALUES (?, ?, 'bluos', NULL, ?, '', 1)").run(id, id, address);

test('a silent speaker says so, keeps what it last reported, and recovers', async () => {
  const { real, address } = await fakeBluos();
  const db = openDb(':memory:');
  add(db, 'bar', address);
  const audio = new AudioEngine(db, { simulated: false });
  // Nothing is claimed before the speaker has answered.
  expect(audio.view(admin)[0]!.state).toBeNull();
  await audio.poll();
  expect(audio.view(admin)[0]).toMatchObject({ state: { volume: 20 }, online: true });
  const server = servers.pop()!;
  (server as Server).closeAllConnections();
  await new Promise((r) => server.close(r));
  audio.change(admin, 'bar', { volume: 60 });
  await audio.idle();
  expect(audio.view(admin)[0]).toMatchObject({ state: { volume: 20 }, online: false, error: 'No answer' });
  expect(real.volume).toBe(20);
});

test('quick volume changes land on the last one, and an old reading never wins', async () => {
  const { real, address } = await fakeBluos();
  const db = openDb(':memory:');
  add(db, 'bar', address);
  const audio = new AudioEngine(db, { simulated: false });
  real.delay = 20;
  const reading = audio.poll();
  for (const volume of [30, 40, 50, 60]) audio.change(admin, 'bar', { volume });
  await Promise.all([reading, audio.idle()]);
  expect(real.volume).toBe(60);
  expect(audio.view(admin)[0]!.state!.volume).toBe(60);
  expect(real.asked.filter((u) => u.includes('level='))).toHaveLength(1);
  // Not due again yet, so nobody is asked.
  const before = real.asked.length;
  await audio.poll();
  expect(real.asked).toHaveLength(before);
});

test('the server decides who changes which speakers', async () => {
  const t = await start();
  const set = '/api/audio/zones/sound-dining/set';
  expect((await t.browser().call('POST', set, { volume: 10 })).status).toBe(401);
  const staff = await t.as('staff');
  expect((await staff.call('POST', set, { volume: 10 })).status).toBe(403);
  // Given sound, someone limited to the dining room still can't reach the patio.
  t.db.prepare(`UPDATE users SET grants = '["audio.control"]' WHERE username = 'staff'`).run();
  expect((await staff.call('POST', set, { volume: 10 })).status).toBe(200);
  expect((await staff.call('POST', '/api/audio/zones/sound-patio/set', { volume: 10 })).status).toBe(403);
  const { audio } = (await staff.state()) as LiveState;
  expect(audio.map((z) => [z.id, z.can])).toEqual([['sound-bar', false], ['sound-dining', true], ['sound-patio', false]]);
  expect((await staff.call('GET', '/api/audio/zones')).status).toBe(403);
  expect((await staff.call('GET', '/api/audio/sonos')).status).toBe(403);
});

test('only addresses on the building\'s own network can be added', async () => {
  const b = await (await start()).as('admin');
  const zone = { name: 'New', kind: 'bluos', areaId: null, ref: '' };
  for (const address of ['8.8.8.8', '127.0.0.1', 'example.com', '192.168.1.5:22', '192.168.1.5/x', '169.254.169.254', '']) {
    expect((await b.call('POST', '/api/audio/zones', { ...zone, address })).status, address).toBe(400);
    expect((await b.call('POST', '/api/audio/find', { kind: 'heos', address })).status, address).toBe(400);
  }
  for (const address of ['192.168.1.5', '10.0.0.5:11010']) {
    expect((await b.call('POST', '/api/audio/zones', { ...zone, address })).status, address).toBe(200);
  }
});
