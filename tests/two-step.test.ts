import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { codeAt } from '../src/server/two-step.ts';
import { Vault } from '../src/server/vault.ts';
import { DEMO_PASSWORD, DEMO_PIN } from '../src/server/seed.ts';
import { start } from './helpers.ts';

type Site = Awaited<ReturnType<typeof start>>;
type Browser = ReturnType<Site['browser']>;
const OUTSIDE = { 'cf-connecting-ip': '203.0.113.9' };

beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 }));
afterEach(() => void vi.useRealTimers());
const wait = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);

const bytes = (secret: string) => {
  const bits = [...secret].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
};
const code = (secret: string, offset = 0) => codeAt(bytes(secret), Math.floor(Date.now() / 30_000) + offset);

async function enroll(b: Browser) {
  const started = await b.call('POST', '/api/me/two-step/start');
  expect(started.status).toBe(200);
  const done = await b.call('POST', '/api/me/two-step/confirm', { code: code(started.body.secret) });
  expect(done.status).toBe(200);
  wait(30);
  return { secret: started.body.secret as string, codes: done.body.codes as string[] };
}
const ticketFor = async (b: Browser, username: string) => (await b.login(username)).body.ticket as string;
const finish = (b: Browser, ticket: string, given: string) => b.call('POST', '/api/login-code', { ticket, code: given });

test('codes match the published examples for authenticator apps', () => {
  const secret = Buffer.from('12345678901234567890');
  expect(codeAt(secret, Math.floor(59 / 30))).toBe('287082');
  expect(codeAt(secret, Math.floor(1111111109 / 30))).toBe('081804');
  expect(codeAt(secret, Math.floor(20000000000 / 30))).toBe('353130');
});

test('once it is on, the password alone does not sign anyone in', async () => {
  const t = await start();
  const phone = await t.as('manager');
  const other = await t.as('manager');
  const { secret } = await enroll(phone);
  expect((await phone.call('GET', '/api/state')).status).toBe(200);
  expect((await other.call('GET', '/api/state')).status).toBe(401);

  const b = t.browser();
  const ticket = await ticketFor(b, 'manager');
  expect(ticket).toBeTruthy();
  expect(b.cookies).toEqual({});
  expect((await b.call('GET', '/api/state')).status).toBe(401);
  expect((await finish(b, ticket, '000000')).status).toBe(401);
  expect((await finish(b, 'made-up', code(secret))).status).toBe(401);
  expect((await finish(b, ticket, code(secret))).status).toBe(200);
  expect((await b.call('GET', '/api/state')).status).toBe(200);
  expect((await finish(t.browser(), ticket, code(secret, 1))).body.code).toBe('expired');
});

test('a code works once, and old codes and tickets stop working', async () => {
  const t = await start();
  const { secret } = await enroll(await t.as('manager'));
  const used = code(secret);
  expect((await finish(t.browser(), await ticketFor(t.browser(), 'manager'), used)).status).toBe(200);
  expect((await finish(t.browser(), await ticketFor(t.browser(), 'manager'), used)).status).toBe(401);
  wait(120);
  expect((await finish(t.browser(), await ticketFor(t.browser(), 'manager'), used)).status).toBe(401);
  const late = await ticketFor(t.browser(), 'manager');
  wait(301);
  expect((await finish(t.browser(), late, code(secret))).body.code).toBe('expired');
});

test('wrong codes pause sign-in, even at the same moment and with a new ticket', async () => {
  const t = await start();
  const { secret } = await enroll(await t.as('manager'));
  const ticket = await ticketFor(t.browser(), 'manager');
  const wrong = String((Number(code(secret)) + 1) % 1_000_000).padStart(6, '0');
  const tries = await Promise.all(Array.from({ length: 12 }, () => finish(t.browser(), ticket, wrong)));
  expect(tries.map((r) => r.status).sort()).toEqual([...Array(5).fill(401), ...Array(7).fill(429)]);
  expect((await finish(t.browser(), await ticketFor(t.browser(), 'manager'), code(secret))).status).toBe(429);
  wait(5 * 60 + 1);
  expect((await finish(t.browser(), await ticketFor(t.browser(), 'manager'), code(secret))).status).toBe(200);
});

test('each recovery code works once', async () => {
  const t = await start();
  const phone = await t.as('manager');
  const { secret, codes } = await enroll(phone);
  expect(new Set(codes).size).toBe(10);
  const typed = codes[0]!.toLowerCase().replaceAll('-', ' ');
  expect((await finish(t.browser(), await ticketFor(t.browser(), 'manager'), typed)).status).toBe(200);
  expect((await finish(t.browser(), await ticketFor(t.browser(), 'manager'), typed)).status).toBe(401);
  expect((await phone.call('GET', '/api/me/two-step')).body.codesLeft).toBe(9);
  const fresh = await phone.call('POST', '/api/me/two-step/codes', { code: code(secret) });
  expect(fresh.body.codes).toHaveLength(10);
  expect((await finish(t.browser(), await ticketFor(t.browser(), 'manager'), codes[1]!)).status).toBe(401);
});

test('turning it on, off or over needs more than an open session', async () => {
  const t = await start();
  const phone = await t.as('manager');
  wait(11 * 60);
  expect((await phone.call('POST', '/api/me/two-step/start')).body.code).toBe('confirm_password');
  expect((await phone.call('POST', '/api/me/two-step/start', { password: 'nope' })).status).toBe(403);
  const started = await phone.call('POST', '/api/me/two-step/start', { password: DEMO_PASSWORD });
  const secret = started.body.secret as string;
  expect((await phone.call('POST', '/api/me/two-step/confirm', { code: code(secret) })).status).toBe(200);
  wait(30);
  expect((await phone.call('POST', '/api/me/two-step/start', { password: DEMO_PASSWORD })).status).toBe(409);
  expect((await phone.call('POST', '/api/me/two-step/off', { password: 'nope', code: code(secret) })).status).toBe(403);
  expect((await phone.call('POST', '/api/me/two-step/off', { password: DEMO_PASSWORD, code: '000000' })).status).toBe(401);
  expect((await phone.call('POST', '/api/me/two-step/off', { password: DEMO_PASSWORD, code: code(secret) })).status).toBe(200);
  expect((await t.browser().login('manager')).body).toEqual({ ok: true });
});

test('an admin can require it for a role, and nothing works until it is set up', async () => {
  const t = await start();
  const admin = await t.as('admin');
  const manager = await t.as('manager');
  const staff = await t.as('staff');
  expect((await manager.call('PUT', '/api/two-step-policy', { requiredFor: [] })).status).toBe(403);
  expect((await admin.call('PUT', '/api/two-step-policy', { requiredFor: ['manager', 'made-up'] })).status).toBe(200);
  expect((await admin.call('GET', '/api/users')).body.twoStepFor).toEqual(['manager']);

  expect((await staff.call('GET', '/api/state')).status).toBe(200);
  for (const url of ['/api/state', '/api/users', '/api/log', '/api/stream']) {
    expect((await manager.call('GET', url)).body.code).toBe('set_up_two_step');
  }
  expect((await manager.apply([{ screenId: 's1', power: true }])).body.code).toBe('set_up_two_step');
  expect((await manager.call('GET', '/api/session')).body.me.mustSetUpTwoStep).toBe(true);
  await enroll(manager);
  expect((await manager.call('GET', '/api/state')).status).toBe(200);
  await admin.call('PUT', '/api/two-step-policy', { requiredFor: 'all' });
  expect((await staff.call('GET', '/api/state')).status).toBe(403);
  expect((await admin.call('GET', '/api/state')).status).toBe(403);
});

test('a lost phone can be reset, but only by someone above', async () => {
  const t = await start();
  const admin = await t.as('admin');
  const manager = await t.as('manager');
  await enroll(manager);
  await enroll(admin);
  const id = (name: string) => t.user(name).id;
  expect((await (await t.as('staff')).call('DELETE', `/api/users/${id('manager')}/two-step`)).status).toBe(403);
  expect((await manager.call('DELETE', `/api/users/${id('admin')}/two-step`)).status).toBe(403);
  expect((await admin.call('DELETE', `/api/users/${id('admin')}/two-step`)).body.code).toBe('self');

  // Even someone allowed to manage roles can't take the second step away from an admin.
  t.db.prepare("UPDATE users SET grants = '[\"roles.manage\"]' WHERE id = ?").run(id('manager'));
  expect((await manager.call('DELETE', `/api/users/${id('admin')}/two-step`)).status).toBe(403);

  expect((await admin.call('DELETE', `/api/users/${id('manager')}/two-step`)).status).toBe(200);
  expect((await manager.call('GET', '/api/state')).status).toBe(401);
  expect((await t.browser().login('manager')).body).toEqual({ ok: true });
});

test('through a tunnel, only two-step sign-ins get in', async () => {
  const t = await start();
  const outside = t.browser(OUTSIDE);
  expect((await outside.login('manager')).body.code).toBe('two_step_needed');

  // A session from the bar's own network, without a code, doesn't work from outside.
  const inside = await t.as('manager');
  Object.assign(outside.cookies, inside.cookies);
  expect((await outside.call('GET', '/api/state')).status).toBe(401);
  expect((await outside.call('GET', '/api/session')).body.me).toBeNull();

  const { secret } = await enroll(inside);
  const away = t.browser(OUTSIDE);
  expect((await finish(away, await ticketFor(away, 'manager'), code(secret))).status).toBe(200);
  expect((await away.call('GET', '/api/state')).status).toBe(200);
});

test('first setup, PINs and tablets never work through a tunnel', async () => {
  const fresh = await start(0, false, false);
  const setup = { siteName: 'Test bar', name: 'Ada', username: 'ada', password: 'long-enough-1', code: fresh.setupCode };
  expect((await fresh.browser(OUTSIDE).call('POST', '/api/setup', setup)).body.code).toBe('inside_only');

  const t = await start();
  const admin = await t.as('admin');
  await admin.call('POST', '/api/tablets', { name: 'Bar iPad' });
  const pin = { userId: t.user('staff').id, pin: DEMO_PIN };
  const outside = t.browser(OUTSIDE);
  Object.assign(outside.cookies, admin.cookies);
  expect((await outside.call('GET', '/api/session')).body.tablet).toBeNull();
  expect((await outside.call('POST', '/api/login-pin', pin)).body.code).toBe('inside_only');
  expect((await admin.call('POST', '/api/login-pin', pin)).status).toBe(200);
});

test('guessing from many outside addresses is slowed, without locking out the bar', async () => {
  const t = await start();
  const statuses: number[] = [];
  for (let i = 0; i < 40; i++) {
    const b = t.browser({ 'cf-connecting-ip': `203.0.113.${i}` });
    statuses.push((await b.login('manager', 'wrong-password')).status);
  }
  expect(statuses.filter((s) => s === 401)).toHaveLength(30);
  expect(statuses.at(-1)).toBe(429);
  expect((await t.browser().login('manager')).status).toBe(200);
  // Dozens of deliberately slow password checks can pass the usual 5 seconds on a busy machine.
}, 20_000);

test('secrets are encrypted in the database and tied to their owner', async () => {
  const t = await start();
  const { secret, codes } = await enroll(await t.as('manager'));
  const stored = JSON.stringify([t.db.prepare('SELECT * FROM two_step').all(), t.db.prepare('SELECT * FROM recovery_codes').all()]);
  expect(stored).not.toContain(secret);
  expect(stored).not.toContain(bytes(secret).toString('base64'));
  expect(stored).not.toContain(codes[0]!.replaceAll('-', ''));

  const vault = new Vault(randomBytes(32));
  const sealed = vault.seal(Buffer.from('secret'), 'u1');
  expect(vault.open(sealed, 'u1').toString()).toBe('secret');
  expect(() => vault.open(sealed, 'u2')).toThrow();
  expect(() => new Vault(randomBytes(32)).open(sealed, 'u1')).toThrow();
});
