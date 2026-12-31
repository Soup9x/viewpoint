import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { openDb } from '../src/server/db.ts';
import { Simulator } from '../src/server/devices.ts';
import { Engine } from '../src/server/engine.ts';
import { Monitor } from '../src/server/monitor.ts';
import { DEMO_PIN, seedDemo } from '../src/server/seed.ts';
import { Auth } from '../src/server/auth.ts';
import { ServerLog, redact } from '../src/server/server-log.ts';
import type { Overview, Problem, ServerLogEntry } from '../src/shared/console.ts';
import { start } from './helpers.ts';

const PAGES = ['/api/console/overview', '/api/console/problems', '/api/console/logs', '/api/console/logs.txt', '/api/console/updates'];
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
const folder = () => mkdtempSync(join(tmpdir(), 'viewpoint-console-'));

test('only an admin gets anything from the server console', async () => {
  const t = await start();
  for (const url of PAGES) expect((await t.browser().call('GET', url)).status).toBe(401);
  for (const who of ['manager', 'shift', 'staff']) {
    const b = await t.as(who);
    for (const url of PAGES) expect((await b.call('GET', url)).status).toBe(403);
    expect((await b.call('POST', '/api/console/updates/check')).status).toBe(403);
  }
  const admin = await t.as('admin');
  expect((await admin.call('GET', '/api/console/overview')).status).toBe(200);
});

test('giving someone every permission still does not open the console', async () => {
  const t = await start();
  const admin = await t.as('admin');
  const manager = await t.as('manager');
  await admin.call('PATCH', `/api/users/${t.user('manager').id}`, { grants: ['roles.manage', 'layout.edit', 'users.manage'] });
  expect((await manager.call('GET', '/api/console/overview')).status).toBe(403);
});

test('an admin on a phone, or signed in with a PIN, is refused', async () => {
  const t = await start();
  const phone = t.browser({ 'user-agent': IPHONE });
  await phone.login('admin');
  expect((await phone.call('GET', '/api/state')).status).toBe(200);
  for (const url of PAGES) expect((await phone.call('GET', url)).body.code).toBe('computer_only');

  const tablet = await t.as('admin');
  await tablet.call('POST', '/api/tablets', { name: 'Bar tablet' });
  await tablet.call('POST', '/api/logout');
  expect((await tablet.call('POST', '/api/login-pin', { userId: t.user('admin').id, pin: DEMO_PIN })).status).toBe(200);
  expect((await tablet.call('GET', '/api/console/overview')).body.code).toBe('need_password');
});

test('a TV that stops answering is reported, and one on infrared is never called answering', async () => {
  const t = await start();
  const admin = await t.as('admin');
  const before = (await admin.call('GET', '/api/console/overview')).body as Overview;
  const all = (await admin.state()).screens.flatMap((s) => s.tvs);
  expect(before.tvs.lastSent).toBe(all.filter((v) => v.control === 'ir').length);
  expect(before.tvs.lastSent).toBeGreaterThan(0);
  expect(before.tvs.answering).toBe(all.length - before.tvs.lastSent);

  const tv = (await admin.screen('bar-1')).tvs[0]!;
  await admin.call('POST', `/api/simulate/${tv.id}`, { action: 'offline' });
  const after = (await admin.call('GET', '/api/console/overview')).body as Overview;
  expect(after.tvs.silent).toEqual(['Bar 1']);
  expect(after.notices.some((n) => n.text === 'Bar 1 is not answering')).toBe(true);
});

test('once a TV is real, practice TVs are not counted as answering or silent', () => {
  const engine = new Engine(openDb(':memory:'), new Simulator(0));
  const snapshot = engine.snapshot({ id: '', permissions: [], areaIds: null } as never);
  const tv = (name: string, simulated: boolean, online: boolean, control = 'network') => ({ name, kind: 'single', tvs: [{ id: name, name, control, online, simulated }] });
  const screens = [tv('Real on', false, true), tv('Real off', false, false), tv('Real IR', false, true, 'ir'), tv('Pretend on', true, true), tv('Pretend off', true, false)];
  const log = new ServerLog();
  const monitor = new Monitor({ engine, log });
  const see = vi.spyOn(engine, 'snapshot').mockReturnValue({ ...snapshot, simulated: false, screens } as never);
  expect(monitor.overview(1, 0).tvs).toEqual({ answering: 1, silent: ['Real off'], lastSent: 1, practice: 2 });
  expect(log.list().map((e) => e.message)).toEqual(['Real off stopped answering']);
  see.mockReturnValue({ ...snapshot, simulated: true, screens } as never);
  expect(monitor.overview(1, 0).tvs).toMatchObject({ answering: 2, practice: 0 });
  monitor.close();
});

test('the log says when a TV drops off and comes back, once each', async () => {
  const db = openDb(':memory:');
  await seedDemo(db, new Auth(db));
  const engine = new Engine(db, new Simulator(0));
  const log = new ServerLog();
  const monitor = new Monitor({ engine, log });
  const tv = (db.prepare("SELECT id FROM tvs WHERE screen_id = 'bar-1'").get() as { id: string }).id;
  engine.sim.setOffline(tv, true);
  await engine.poll();
  monitor.tick();
  monitor.tick();
  engine.sim.setOffline(tv, false);
  await engine.poll();
  monitor.tick();
  monitor.close();
  expect(log.list().map((e) => e.message)).toEqual(['Bar 1 is answering again', 'Bar 1 stopped answering']);
});

test('a crash inside a request shows up in the console, and the person only sees a plain message', async () => {
  const t = await start();
  const admin = await t.as('admin');
  vi.spyOn(t.engine, 'snapshot').mockImplementationOnce(() => { throw new Error('boom password=hunter22'); });
  const res = await admin.call('GET', '/api/state');
  expect(res.status).toBe(500);
  expect(JSON.stringify(res.body)).not.toContain('boom');
  const [problem] = (await admin.call('GET', '/api/console/problems')).body as Problem[];
  expect(problem).toMatchObject({ level: 'error', count: 1, message: 'GET /api/state failed: boom password=[hidden]' });
  expect(JSON.stringify(problem)).not.toContain('hunter22');
});

test('wrong sign-ins are logged without the username or password', async () => {
  const t = await start();
  await t.browser().login('admin', 'not-the-password');
  const admin = await t.as('admin');
  const rows = (await admin.call('GET', '/api/console/logs?level=warning')).body as ServerLogEntry[];
  expect(rows).toHaveLength(1);
  expect(rows[0]!.message).toBe('Wrong sign-in from 127.0.0.1');
});

test('secrets are taken out of the log', () => {
  const token = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9f';
  for (const secret of [
    `cookie: __Host-vp_session=${token}`, `Authorization: Bearer ${token}`, `{"password":"hunter22 x"}`, `pin=2468`, `secret: 'hunter22'`,
    `https://user:hunter22@example.com/`, `https://example.com/?code=hunter22`, `stray ${token}`,
    `otpauth://totp/Viewpoint?secret=hunter22`, `-----BEGIN PRIVATE KEY-----\nhunter22\n-----END PRIVATE KEY-----`,
  ]) {
    const out = redact(secret);
    expect(out).toContain('[hidden]');
    for (const leak of [token, 'hunter22', '2468']) expect(out).not.toContain(leak);
  }
  const useful = 'Error: No answer\n    at Engine.poll (/app/src/server/engine.ts:512:20)';
  expect(redact(useful)).toBe(useful);
});

test('the log survives a restart, stays private, and notices a shutdown that went wrong', () => {
  const dir = folder();
  const first = new ServerLog(dir);
  first.started('1');
  first.add('error', 'It broke', new Error('why'));
  expect(statSync(join(dir, 'server.log')).mode & 0o077).toBe(0);

  const second = new ServerLog(dir);
  second.started('1');
  expect(second.list().map((e) => e.level)).toEqual(['info', 'warning', 'error', 'info']);
  second.stopped();
  const third = new ServerLog(dir);
  third.started('1');
  expect(third.list({ levels: ['warning'] })).toHaveLength(1);

  // A line cut short by a power cut doesn't lose the rest.
  writeFileSync(join(dir, 'server.log'), `${readFileSync(join(dir, 'server.log'), 'utf8')}{"id":99,"mess`);
  expect(new ServerLog(dir).list()).toHaveLength(third.list().length);
});

test('a problem that keeps repeating does not bury the rest', () => {
  vi.useFakeTimers();
  const log = new ServerLog();
  for (let i = 0; i < 30; i++) {
    log.add('error', 'Same thing');
    vi.advanceTimersByTime(4000);
  }
  vi.useRealTimers();
  expect(log.list()).toHaveLength(2);
  expect(log.problems(0)).toMatchObject([{ message: 'Same thing', count: 2 }]);
});

test("Docker's log gets the same lines as the console, with secrets taken out", () => {
  const real = { error: console.error, warn: console.warn };
  const lines: string[] = [];
  const spies = [process.stdout, process.stderr].map((s) => vi.spyOn(s, 'write').mockImplementation((text) => lines.push(String(text)) > 0));
  const log = new ServerLog();
  try {
    log.capture();
    log.add('info', 'Hello');
    console.error(new Error('broke with password=hunter22'));
  } finally {
    for (const s of spies) s.mockRestore();
    Object.assign(console, real);
    process.removeAllListeners('uncaughtExceptionMonitor');
  }
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatch(/^\d{4}-\d\d-\d\dT\S+Z INFO    Hello\n$/);
  expect(lines[1]).toContain('ERROR   broke with password=[hidden]\n    Error: broke');
  expect(lines.join('')).not.toContain('hunter22');
  expect(log.list()).toHaveLength(2);
});

test('the server log keeps the reason a TV did not answer', async () => {
  const warn = vi.spyOn(console, 'warn').mockReturnValue();
  const t = await start();
  const admin = await t.as('admin');
  const tv = (await admin.screen('bar-1')).tvs[0]!;
  await admin.call('POST', `/api/simulate/${tv.id}`, { action: 'offline' });
  await admin.apply([{ screenId: 'bar-1', power: false }]);
  await t.engine.idle();
  const calls = [...warn.mock.calls];
  warn.mockRestore();
  expect(calls).toEqual([['Bar 1: No answer from Bar 1', expect.any(Error)]]);
});

test('checking for updates compares this copy with GitHub, only when asked', async () => {
  const root = folder();
  const commit = 'a'.repeat(40);
  writeFileSync(join(root, 'package.json'), '{"version":"0.1.0"}');
  const engine = new Engine(openDb(':memory:'), new Simulator(0));
  const asked: string[] = [];
  const answer = {
    ahead_by: 3,
    commits: ['Add speakers\n\nLong story', 'Merge pull request #1', 'Fix undo'].map((message) => ({ commit: { message, committer: { date: '2026-12-30T10:00:00Z' } } })),
  };
  const make = (status = 200) =>
    new Monitor({ engine, log: new ServerLog(), root, fetch: async (url) => { asked.push(String(url)); return Response.json(answer, { status }); } });

  await expect(make().checkForUpdates()).rejects.toThrow("wasn't made by the installer");
  writeFileSync(join(root, 'build.json'), JSON.stringify({ version: '0.1.0-aaaaaaa', commit, builtAt: '2026-12-29T10:00:00Z' }));
  const monitor = make();
  monitor.updates();
  monitor.overview(1, 0);
  expect(asked).toEqual([]);
  expect(await monitor.checkForUpdates()).toMatchObject({ behind: 2, changes: [{ title: 'Fix undo' }, { title: 'Add speakers' }] });
  expect(asked).toEqual([`https://api.github.com/repos/Soup9x/viewpoint/compare/${commit}...main`]);
  await expect(make(404).checkForUpdates()).rejects.toThrow("doesn't have this version");
});
