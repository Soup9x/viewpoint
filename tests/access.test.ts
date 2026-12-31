import { beforeEach, expect, test, vi } from 'vitest';
import { PIN_IDLE } from '../src/server/auth.ts';
import { DEMO_PASSWORD, DEMO_PIN } from '../src/server/seed.ts';
import { start } from './helpers.ts';

let t: Awaited<ReturnType<typeof start>>;
beforeEach(async () => {
  t = await start();
});

const person = { name: 'New Person', username: 'new.person', password: 'temporary-pass', areaIds: [], grants: [], denies: [] };

test('nothing works without signing in', async () => {
  const b = t.browser();
  for (const url of ['/api/state', '/api/stream', '/api/log', '/api/users', '/api/tablets']) {
    expect((await b.call('GET', url)).status).toBe(401);
  }
  expect((await b.apply([{ screenId: 'bar-1', power: false }])).status).toBe(401);
});

test('requests from other websites are refused', async () => {
  const res = await t.app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: DEMO_PASSWORD } });
  expect(res.statusCode).toBe(403);
});

test('staff can only change channels in their own areas', async () => {
  const b = await t.as('staff');
  expect((await b.apply([{ screenId: 'dining-1', contentId: 'ch:362' }])).status).toBe(200);
  expect((await b.apply([{ screenId: 'bar-1', contentId: 'ch:362' }])).status).toBe(403);
  expect((await b.apply([{ screenId: 'dining-1', power: false }])).status).toBe(403);
  // This one is off, and turning it on needs the power permission.
  expect((await b.apply([{ screenId: 'dining-4', contentId: 'ch:362' }])).status).toBe(403);
  expect((await b.call('POST', '/api/presets/preset-1/apply')).status).toBe(403);
  expect((await b.apply([{ screenId: 'big-four', contentId: 'ch:362' }], true)).status).toBe(403);
});

test('one person can be given or denied a permission on top of their role', async () => {
  const admin = await t.as('admin');
  const staff = await t.as('staff');
  const shift = await t.as('shift');
  await admin.call('PATCH', `/api/users/${t.user('staff').id}`, { grants: ['screens.power'] });
  await admin.call('PATCH', `/api/users/${t.user('shift').id}`, { denies: ['group.control'] });
  expect((await staff.apply([{ screenId: 'dining-1', power: false }])).status).toBe(200);
  expect((await shift.apply([{ screenId: 'big-four', contentId: 'ch:362' }], true)).status).toBe(403);
});

test('managers only manage roles below their own', async () => {
  const b = await t.as('manager');
  expect((await b.call('POST', '/api/users', { ...person, roleId: 'staff' })).status).toBe(200);
  expect((await b.call('POST', '/api/users', { ...person, username: 'x2', roleId: 'manager' })).status).toBe(403);
  expect((await b.call('POST', '/api/users', { ...person, username: 'x3', roleId: 'admin' })).status).toBe(403);
  expect((await b.call('POST', '/api/users', { ...person, username: 'x4', roleId: 'staff', grants: ['layout.edit'] })).status).toBe(403);
  expect((await b.call('PATCH', `/api/users/${t.user('admin').id}`, { password: 'taken-over-123' })).status).toBe(403);
  expect((await b.call('PATCH', `/api/users/${t.user('manager').id}`, { grants: ['roles.manage'] })).status).toBe(403);
  expect((await b.call('PUT', '/api/roles/staff', { name: 'Staff', rank: 10, permissions: ['roles.manage'], areaScoped: false })).status).toBe(403);
});

test('there is always an admin', async () => {
  const b = await t.as('admin');
  const me = t.user('admin').id;
  expect((await b.call('PATCH', `/api/users/${me}`, { active: false })).status).toBe(409);
  expect((await b.call('PATCH', `/api/users/${me}`, { roleId: 'staff' })).status).toBe(409);
  expect((await b.call('PUT', '/api/roles/admin', { name: 'Admin', rank: 1, permissions: [], areaScoped: true })).status).toBe(409);
});

test('turning off an account signs that person out everywhere', async () => {
  const admin = await t.as('admin');
  const shift = await t.as('shift');
  await admin.call('PATCH', `/api/users/${t.user('shift').id}`, { active: false });
  expect((await shift.call('GET', '/api/state')).status).toBe(401);
  expect((await shift.login('shift')).status).toBe(401);
});

test('new people must replace the temporary password first', async () => {
  const admin = await t.as('admin');
  await admin.call('POST', '/api/users', { ...person, roleId: 'shift-lead' });
  const b = t.browser();
  await b.login('new.person', person.password);
  expect((await b.call('GET', '/api/state')).body.code).toBe('change_password');
  await b.call('POST', '/api/me/password', { current: person.password, password: 'my-own-password' });
  expect((await b.call('GET', '/api/state')).status).toBe(200);
});

test('a PIN only works on an approved tablet, and never for admin work', async () => {
  const userId = t.user('admin').id;
  const b = t.browser();
  expect((await b.call('POST', '/api/login-pin', { userId, pin: DEMO_PIN })).status).toBe(403);
  await b.login('admin');
  await b.call('POST', '/api/tablets', { name: 'Bar iPad' });
  await b.call('POST', '/api/logout');
  expect((await b.call('GET', '/api/session')).body.tablet.people).toHaveLength(4);
  expect((await b.call('POST', '/api/login-pin', { userId, pin: DEMO_PIN })).status).toBe(200);
  expect((await b.apply([{ screenId: 'bar-1', contentId: 'ch:362' }])).status).toBe(200);
  expect((await b.call('GET', '/api/users')).body.code).toBe('need_password');
});

test('removing a tablet ends its PIN sessions', async () => {
  const b = t.browser();
  await b.login('admin');
  await b.call('POST', '/api/tablets', { name: 'Bar iPad' });
  await b.call('POST', '/api/login-pin', { userId: t.user('shift').id, pin: DEMO_PIN });
  const admin = await t.as('admin');
  const { tablets } = (await admin.call('GET', '/api/tablets')).body;
  await admin.call('DELETE', `/api/tablets/${tablets[0].id}`);
  expect((await b.call('GET', '/api/state')).status).toBe(401);
});

test('an idle tablet locks itself', async () => {
  const b = t.browser();
  await b.login('admin');
  await b.call('POST', '/api/tablets', { name: 'Bar iPad' });
  await b.call('POST', '/api/login-pin', { userId: t.user('shift').id, pin: DEMO_PIN });
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + PIN_IDLE + 1000);
  expect((await b.call('GET', '/api/state')).status).toBe(401);
  clock.mockRestore();
});

test('wrong PINs and passwords get locked out', async () => {
  const b = t.browser();
  await b.login('admin');
  await b.call('POST', '/api/tablets', { name: 'Bar iPad' });
  const userId = t.user('shift').id;
  for (let i = 0; i < 5; i++) expect((await b.call('POST', '/api/login-pin', { userId, pin: '0000' })).status).toBe(401);
  expect((await b.call('POST', '/api/login-pin', { userId, pin: DEMO_PIN })).status).toBe(429);
  for (let i = 0; i < 5; i++) expect((await b.login('manager', 'wrong')).status).toBe(401);
  expect((await b.login('manager')).status).toBe(429);
});

test('changes are written to the activity log with a name', async () => {
  const shift = await t.as('shift');
  await shift.apply([{ screenId: 'bar-1', contentId: 'ch:362' }]);
  expect((await shift.call('GET', '/api/log')).status).toBe(403);
  const log = (await (await t.as('manager')).call('GET', '/api/log')).body;
  expect(log[0]).toMatchObject({ who: 'Sam Shift', what: 'Local and National Forecast on Bar 1' });
});

test('devices and areas can be edited, but not into a broken state', async () => {
  const b = await t.as('admin');
  const input = {
    name: 'Hallway', areaId: 'dining', kind: 'single', houseAudio: false,
    tvs: [{ name: 'TV', brand: 'LG', control: 'network' }],
    boxes: [{ kind: 'directv', input: 1, control: 'network' }],
  };
  expect((await b.call('POST', '/api/screens', input)).status).toBe(200);
  expect((await b.state()).screens).toHaveLength(18);
  const clash = { ...input, boxes: [input.boxes[0], { kind: 'roku', input: 1, control: 'ir' }] };
  expect((await b.call('POST', '/api/screens', clash)).status).toBe(400);
  const { areas, screens } = await b.state();
  const layout = { areas: areas.filter((a) => a.id !== 'patio'), screens: screens.filter((s) => s.areaId !== 'patio') };
  expect((await b.call('PUT', '/api/layout', layout)).body.code).toBe('in_use');
  expect((await b.state()).areas).toHaveLength(4);
});

test('someone limited to certain rooms can only manage people limited to those rooms', async () => {
  const admin = await t.as('admin');
  const { body: role } = await admin.call('POST', '/api/roles', { name: 'Room lead', rank: 40, permissions: ['screens.change', 'users.manage'], areaScoped: true });
  await admin.call('POST', '/api/roles', { name: 'Roamer', rank: 5, permissions: ['screens.change'], areaScoped: false });
  const roamer = (await admin.call('GET', '/api/users')).body.roles.find((r: { name: string }) => r.name === 'Roamer').id;
  await admin.call('PATCH', `/api/users/${t.user('manager').id}`, { roleId: role.id, areaIds: ['dining'] });
  const lead = await t.as('manager');
  const add = (username: string, roleId: string, areaIds: string[]) => lead.call('POST', '/api/users', { ...person, username, roleId, areaIds });
  expect((await add('a1', 'staff', ['dining'])).status).toBe(200);
  expect((await add('a2', 'staff', ['dining', 'patio'])).status).toBe(403);
  expect((await add('a3', roamer, [])).status).toBe(403);
  const mine = `/api/users/${t.user('staff').id}`;
  expect((await lead.call('PATCH', mine, { areaIds: ['patio'] })).status).toBe(403);
  expect((await lead.call('PATCH', mine, { name: 'Dee D.' })).status).toBe(200);
  // Resetting the password of someone who reaches further would be a way in.
  await admin.call('PATCH', mine, { areaIds: ['dining', 'patio'] });
  expect((await lead.call('PATCH', mine, { password: 'taken-over-123', areaIds: ['dining'] })).status).toBe(403);
  expect((await lead.call('DELETE', `${mine}/two-step`)).status).toBe(403);
  await admin.call('PATCH', mine, { areaIds: ['dining'] });
  expect((await lead.call('DELETE', `${mine}/two-step`)).status).toBe(200);
});
