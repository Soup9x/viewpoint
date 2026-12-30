import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer as httpServer, type Server } from 'node:http';
import { createServer as tcpServer, type AddressInfo, type Server as TcpServer } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { bluosDriver, findBluos } from '../src/server/audio/bluos.ts';
import { readAnnounce, searchBluos, searchHeos } from '../src/server/audio/discover.ts';
import { AudioEngine } from '../src/server/audio/engine.ts';
import { findHeos, heosDriver } from '../src/server/audio/heos.ts';
import { Sonos } from '../src/server/audio/sonos.ts';
import type { Actor } from '../src/server/auth.ts';
import { getSetting, openDb } from '../src/server/db.ts';
import { Vault } from '../src/server/vault.ts';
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
  const trouble = { offline: false, revoked: false, hold: null as Promise<void> | null };
  let groupId = 'G1';
  const state = { volume: 15, muted: false, fixed: false };
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = String(init?.body ?? '');
    calls.push({ url, method: init?.method ?? 'GET', body });
    if (trouble.offline) throw new TypeError('fetch failed');
    const json = (data: object, status = 200) => new Response(JSON.stringify(data), { status });
    if (url.endsWith('/oauth/access')) await trouble.hold;
    if (url.endsWith('/oauth/access') && trouble.revoked) return json({ error: 'invalid_grant' }, 400);
    if (url.endsWith('/oauth/access')) return json({ access_token: `A${++token}`, refresh_token: `made-up-refresh-token-${token}`, expires_in: 86400 });
    if (new Headers(init?.headers).get('authorization') !== `Bearer A${token}`) return json({}, 401);
    if (url.endsWith('/households')) return json({ households: [{ id: 'H1' }] });
    if (url.endsWith('/groups')) return json({ groups: [{ id: groupId, playbackState: 'PLAYBACK_STATE_PLAYING', playerIds: ['P1'] }], players: [{ id: 'P1', name: 'Dining' }] });
    if (init?.method === 'POST' && !url.includes('/playback/')) Object.assign(state, JSON.parse(body));
    return json(state);
  }) as typeof fetch;
  return { fetcher, calls, trouble, regroup: () => { groupId = 'G2'; }, expire: () => { token++; } };
}
const vault = new Vault(randomBytes(32));
const KEY = { clientId: 'made-up-client-key', secret: 'made-up-client-secret', redirectUri: 'https://example.com/sonos' };

test('Sonos: sign-in is checked, and the secret and tokens never leave the server', async () => {
  const db = openDb(':memory:');
  const fake = fakeSonos();
  const sonos = new Sonos(db, vault, fake.fetcher);
  const state = new URL(sonos.start(KEY)).searchParams.get('state')!;
  await expect(sonos.finish('https://example.com/sonos?code=c&state=wrong')).rejects.toThrow("isn't from this sign-in");
  expect(fake.calls).toEqual([]);
  await sonos.finish(`https://example.com/sonos?code=c&state=${state}`);
  expect(sonos.status()).toEqual({ connected: true, clientId: KEY.clientId, redirectUri: KEY.redirectUri });
  // The database holds nothing readable, and is no use without the key file.
  // Whole made-up values, because a short one can turn up in encrypted text by chance.
  expect(getSetting(db, 'sonos')).toBeTruthy();
  expect(getSetting(db, 'sonos')).not.toMatch(/made-up-(client-key|client-secret|refresh-token)/);
  expect(new Sonos(db, undefined, fake.fetcher).status().connected).toBe(false);
  // Still connected after a restart.
  expect(await new Sonos(db, vault, fake.fetcher).find()).toEqual([{ ref: 'P1', name: 'Dining' }]);
});

test('Sonos: renews an expired sign-in once, and follows a speaker to its new group', async () => {
  const fake = fakeSonos();
  const sonos = new Sonos(openDb(':memory:'), vault, fake.fetcher);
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
  void audio.change(admin, 'bar', { volume: 60 });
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
  for (const volume of [30, 40, 50, 60]) void audio.change(admin, 'bar', { volume });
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

async function connectedSonos(db = openDb(':memory:')) {
  const fake = fakeSonos();
  const sonos = new Sonos(db, vault, fake.fetcher);
  await sonos.finish(`https://example.com/sonos?code=c&state=${new URL(sonos.start(KEY)).searchParams.get('state')}`);
  return { db, fake, sonos };
}

test('Sonos: an outage is not a lost sign-in, but ended access can be connected again', async () => {
  const { fake, sonos } = await connectedSonos();
  const d = sonos.driver('P1');
  fake.trouble.offline = true;
  await expect(d.read()).rejects.toThrow("Can't reach Sonos");
  expect(sonos.status().connected).toBe(true);
  fake.trouble.offline = false;
  expect((await d.read()).volume).toBe(15);
  fake.expire();
  fake.trouble.revoked = true;
  await expect(d.read()).rejects.toThrow('needs to be connected again');
  // Setup shows the connect form again, with the key still filled in.
  expect(sonos.status()).toMatchObject({ connected: false, clientId: KEY.clientId });
});

test('Sonos: disconnecting while a renewal is on its way stays disconnected', async () => {
  const { fake, sonos } = await connectedSonos();
  fake.expire();
  let release = () => {};
  fake.trouble.hold = new Promise((r) => { release = r; });
  const reading = sonos.driver('P1').read();
  const outcome = expect(reading).rejects.toThrow();
  await expect.poll(() => fake.calls.filter((c) => c.body.includes('refresh_token')).length).toBe(1);
  sonos.disconnect();
  release();
  await outcome;
  expect(sonos.status().connected).toBe(false);
});

test('Sonos: a day of checking 20 speakers stays inside the daily limit', async () => {
  const { db, fake, sonos } = await connectedSonos();
  for (let i = 0; i < 20; i++) db.prepare("INSERT INTO audio_zones VALUES (?, ?, 'sonos', NULL, '', 'P1', 1)").run(`z${i}`, `z${i}`);
  const audio = new AudioEngine(db, { simulated: false, sonos });
  const from = Date.now();
  await audio.poll(from);
  await audio.change(admin, 'z3', { volume: 9 });
  await audio.poll(from + 10_000);
  fake.calls.length = 0;
  let rounds = 0;
  for (let at = from + 200_000; at < from + 3_800_000; at += 10_000) {
    sonos['groups'] = null; // real time stands still here, so end the short-lived sharing by hand
    await audio.poll(at);
    rounds++;
  }
  expect(rounds).toBe(360);
  expect(fake.calls.length).toBeGreaterThan(0);
  expect(fake.calls.length * 24).toBeLessThan(20_000);
});

test('HEOS: a dropped connection is reopened, and a dead one fails instead of hanging', async () => {
  const seen: { destroy(): void }[] = [];
  let mute = false;
  const address = await listen(tcpServer((socket) => {
    seen.push(socket);
    socket.on('error', () => {});
    socket.on('data', () => { if (!mute) socket.write('{"heos":{"command":"player/set_mute","result":"success","message":""}}\r\n'); });
  }));
  const d = heosDriver(address, '1');
  await d.setMuted(true);
  seen[0]!.destroy();
  await new Promise((r) => setTimeout(r, 50));
  await d.setMuted(false);
  expect(seen).toHaveLength(2);
  mute = true;
  await expect(d.setMuted(true)).rejects.toThrow('did not answer');
  mute = false;
  await d.setMuted(true);
  expect(seen).toHaveLength(3);
});

const text = (s: string) => Buffer.concat([Buffer.from([s.length]), Buffer.from(s)]);
function announce(records: { kind: number; port?: string }[]) {
  const body = Buffer.concat([
    text('AABBCC'), Buffer.from([4, 8, 8, 8, 8, records.length]),
    ...records.map((r) => Buffer.concat([Buffer.from([0, r.kind, r.port ? 2 : 0]), ...(r.port ? [text('name'), text('Bar'), text('port'), text(r.port)] : [])])),
  ]);
  return Buffer.concat([Buffer.from([6]), Buffer.from('LSDP'), Buffer.from([1, body.length + 2, 0x41]), body]);
}
const answering = async (reply: Buffer | string) => {
  const s = createSocket('udp4');
  s.on('message', (_, from) => s.send(reply, from.port, from.address));
  await new Promise<void>((r) => s.bind(0, '127.0.0.1', r));
  return s;
};

test('finds BluOS players, every zone of a multi-zone one, and ignores junk', async () => {
  expect(readAnnounce(announce([{ kind: 1 }, { kind: 3, port: '11010' }, { kind: 8 }, { kind: 1, port: '22' }]))).toEqual([11000, 11010, 11000]);
  for (const junk of ['', 'hello', '\x06LSDP\x01', '\x06LSDP\x01\x00\x00', '\x06LSDP\x01\x40A\x20x']) expect(readAnnounce(Buffer.from(junk, 'latin1'))).toEqual([]);
  const s = await answering(announce([{ kind: 1 }, { kind: 3, port: '11010' }]));
  // The address is the sender's, not the 8.8.8.8 the packet claims.
  expect(await searchBluos(['127.0.0.1'], s.address().port, 0, 300)).toEqual(['127.0.0.1', '127.0.0.1:11010']);
  s.close();
});

test('finds HEOS speakers and skips other devices', async () => {
  const st = 'urn:schemas-denon-com:device:ACT-Denon:1';
  const heos = await answering(`HTTP/1.1 200 OK\r\nST: ${st}\r\n\r\n`);
  const other = await answering('HTTP/1.1 200 OK\r\nST: upnp:rootdevice\r\n\r\n');
  expect(await searchHeos(['127.0.0.1'], '127.0.0.1', heos.address().port, 300)).toEqual(['127.0.0.1']);
  expect(await searchHeos(['127.0.0.1'], '127.0.0.1', other.address().port, 300)).toEqual([]);
  heos.close();
  other.close();
});

test('only someone who can set up devices may search the network', async () => {
  const t = await start();
  expect((await (await t.as('shift')).call('POST', '/api/audio/search')).status).toBe(403);
  expect((await (await t.as('admin')).call('POST', '/api/audio/search')).body).toHaveLength(2);
});
