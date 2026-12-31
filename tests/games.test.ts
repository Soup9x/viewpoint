import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { buildApp } from '../src/server/app.ts';
import { getSetting } from '../src/server/db.ts';
import { Listings } from '../src/server/games/listings.ts';
import { DEMO_PASSWORD } from '../src/server/seed.ts';
import { Vault } from '../src/server/vault.ts';
import type { GameSettings, GamesView } from '../src/shared/types.ts';
import { start } from './helpers.ts';

const NOW = Date.parse('2026-01-10T02:00:00Z');
const row = (idEvent: string, strEvent: string, strChannel: string, strTimeStamp: string, strCountry = 'United States') =>
  ({ idEvent, strEvent, strSport: 'Basketball', strChannel, strCountry, strTimeStamp, strLogo: null });
const DAYS: Record<string, object[]> = {
  '2026-01-09': [
    row('1', 'Harbor City vs Ridgeline', 'ESPN US', '2026-01-09 23:30:00'),
    row('1', 'Harbor City vs Ridgeline', 'CBS', '2026-01-09 23:30:00'),
    row('2', 'Finished hours ago', 'TNT', '2026-01-09 21:00:00'),
  ],
  '2026-01-10': [
    row('3', 'Lakemont vs Stonebridge', 'ESPN +', '2026-01-10 03:00:00'),
    row('4', 'Shown abroad', 'TSN 1', '2026-01-10 03:00:00', 'Canada'),
    { idEvent: null, strEvent: 'Broken row' },
  ],
  '2026-01-11': [row('5', 'Too far ahead', 'TNT', '2026-01-11 09:00:00')],
};

let asked: string[];
let answer: (url: string) => Response;
let t: Awaited<ReturnType<typeof start>>;
let games: Listings;
let app: Awaited<ReturnType<typeof buildApp>>['app'];

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  asked = [];
  answer = (url) => Response.json({ tvevents: DAYS[new URL(url).searchParams.get('d')!] ?? null });
  t = await start(0, false);
  games = new Listings(t.db, { fetcher: async (url) => { asked.push(String(url)); return answer(String(url)); } });
  ({ app } = await buildApp({ db: t.db, engine: t.engine, games }));
});
afterEach(() => vi.useRealTimers());

const as = async (username: string) => {
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-viewpoint': '1' }, payload: { username, password: DEMO_PASSWORD } });
  const cookies = Object.fromEntries(login.cookies.map((c) => [c.name, c.value]));
  return async <T = { message: string }>(method: 'GET' | 'PUT' | 'DELETE' | 'POST', url: string, payload?: object) => {
    const res = await app.inject({ method, url, cookies, headers: { 'x-viewpoint': '1' }, ...(payload && { payload }) });
    return { status: res.statusCode, body: res.json() as T, raw: res.body };
  };
};

test('nothing is asked for until an admin adds a key', async () => {
  await games.poll();
  const admin = await as('admin');
  expect((await admin<GamesView>('GET', '/api/games')).body).toMatchObject({ source: 'off', games: [] });
  expect(asked).toEqual([]);
  for (const who of ['manager', 'shift', 'staff']) {
    const b = await as(who);
    expect((await b('PUT', '/api/games/key', { key: 'abc987' })).status).toBe(403);
    expect((await b('PUT', '/api/games/numbers', { channels: [] })).status).toBe(403);
    expect((await b('GET', '/api/games/settings')).status).toBe(403);
    expect((await b('DELETE', '/api/games/key')).status).toBe(403);
  }
  expect(asked).toEqual([]);
});

test('games on several channels are one entry, with DIRECTV numbers only where they are known', async () => {
  const admin = await as('admin');
  expect((await admin('PUT', '/api/games/key', { key: 'abc987' })).status).toBe(200);
  expect(asked.every((u) => new URL(u).hostname === 'www.thesportsdb.com')).toBe(true);
  const staff = await as('staff');
  const { body } = await staff<GamesView>('GET', '/api/games');
  // Not the finished one, the Canadian one, the broken one or the one days away. ESPN+ is streaming, so it isn't ESPN.
  expect(body.games).toEqual([
    { id: '1', title: 'Harbor City vs Ridgeline', sport: 'Basketball', startsAt: Date.parse('2026-01-09T23:30:00Z'), channels: [{ name: 'ESPN US', number: '206' }, { name: 'CBS', number: null }] },
    { id: '3', title: 'Lakemont vs Stonebridge', sport: 'Basketball', startsAt: Date.parse('2026-01-10T03:00:00Z'), channels: [{ name: 'ESPN +', number: null }] },
  ]);
});

test('an admin can add a local number, change a national one, and take one away', async () => {
  const admin = await as('admin');
  await admin('PUT', '/api/games/key', { key: 'abc987' });
  const numbers = async () => Object.fromEntries((await admin<GameSettings>('GET', '/api/games/settings')).body.channels.map((c) => [c.name, c.number]));
  expect(await numbers()).toMatchObject({ 'ESPN US': '206', CBS: null, NBC: null });
  const set = (name: string, number: string | null) => admin('PUT', '/api/games/numbers', { channels: [{ name, number }] });
  await set('CBS', '5');
  await set('ESPN US', null);
  expect(await numbers()).toMatchObject({ 'ESPN US': null, CBS: '5' });
  await set('ESPN US', '206');
  expect(await numbers()).toMatchObject({ 'ESPN US': '206', CBS: '5' });
  expect((await set('CBS', '5; drop')).status).toBe(400);
});

test('the key is encrypted, and never sent back or logged', async () => {
  const admin = await as('admin');
  await admin('PUT', '/api/games/key', { key: 'abc987' });
  answer = () => new Response('no', { status: 500 });
  vi.setSystemTime(NOW + 61 * 60_000);
  await games.poll();
  expect(getSetting(t.db, 'games.key')).not.toContain('abc987');
  for (const url of ['/api/games', '/api/games/settings', '/api/state', '/api/log']) expect((await admin('GET', url)).raw).not.toContain('abc987');
  // A database restored without its key file has to be connected again.
  const restored = new Listings(t.db, { vault: new Vault(Buffer.alloc(32)) });
  expect(restored.on).toBe(false);
});

test('a bad key is refused, and the free test key is explained', async () => {
  const admin = await as('admin');
  answer = () => new Response('Invalid key', { status: 200 });
  expect((await admin('PUT', '/api/games/key', { key: 'wrong' })).body.message).toContain("didn't accept the key");
  asked = [];
  expect((await admin('PUT', '/api/games/key', { key: '123' })).body.message).toContain('paid plan');
  expect((await admin('PUT', '/api/games/key', { key: '../x' })).status).toBe(400);
  expect(asked).toEqual([]);
  expect(games.on).toBe(false);
});

test('when the listings stop answering, the old list stays and says so', async () => {
  const admin = await as('admin');
  await admin('PUT', '/api/games/key', { key: 'abc987' });
  const before = asked.length;
  await games.poll();
  expect(asked).toHaveLength(before);
  answer = () => new Response('', { status: 503 });
  vi.setSystemTime(NOW + 61 * 60_000);
  await games.poll();
  expect((await admin<GamesView>('GET', '/api/games')).body).toMatchObject({ updatedAt: NOW, problem: expect.stringContaining('trouble') });
  expect(games.view().games).not.toHaveLength(0);
  // It asks again in minutes, not at every poll.
  const tried = asked.length;
  await games.poll();
  expect(asked).toHaveLength(tried);
  answer = () => Response.json({ tvevents: null });
  vi.setSystemTime(NOW + 67 * 60_000);
  await games.poll();
  expect(games.view()).toMatchObject({ problem: null, games: [] });
});

test('disconnecting forgets the games', async () => {
  const admin = await as('admin');
  await admin('PUT', '/api/games/key', { key: 'abc987' });
  await admin('DELETE', '/api/games/key');
  asked = [];
  vi.setSystemTime(NOW + 120 * 60_000);
  await games.poll();
  expect(asked).toEqual([]);
  expect(games.view()).toMatchObject({ source: 'off', games: [] });
});
