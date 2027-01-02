import { expect, test } from 'vitest';
import { seedRoles } from '../src/server/auth.ts';
import { ROLE_TEMPLATES } from '../src/shared/types.ts';
import { start } from './helpers.ts';

test('a new install has one admin, who creates the roles and the people', async () => {
  const t = await start(0, false, false);
  const admin = t.browser();
  const account = { siteName: 'Test bar', name: 'Ada', username: 'ada', password: 'long-enough-1' };
  expect((await admin.call('GET', '/api/session')).body.needsSetup).toBe(true);
  expect((await admin.call('POST', '/api/setup', { ...account, code: 'wrong' })).status).toBe(403);
  expect((await admin.call('POST', '/api/setup', { ...account, code: t.setupCode })).status).toBe(200);

  // No made-up bar: one empty room, and no pretend TVs.
  expect(await admin.state()).toMatchObject({ demo: false, screens: [], presets: [] });

  const first = (await admin.call('GET', '/api/users')).body;
  expect(first.users.map((u: { roleId: string }) => u.roleId)).toEqual(['admin']);
  expect(first.roles.map((r: { id: string }) => r.id)).toEqual(['admin']);
  expect((await t.browser().call('POST', '/api/setup', { ...account, username: 'eve', code: t.setupCode })).status).toBe(409);

  const { id: _id, ...manager } = ROLE_TEMPLATES[0]!;
  const role = await admin.call('POST', '/api/roles', manager);
  expect(role.status).toBe(200);
  const person = { name: 'Max', username: 'max', password: 'temporary-1', roleId: role.body.id, areaIds: [], grants: [], denies: [] };
  expect((await admin.call('POST', '/api/users', person)).status).toBe(200);
  expect((await t.browser().login('max', 'temporary-1')).status).toBe(200);
});

test('a deleted role stays deleted after a restart, and Admin always stays', async () => {
  const t = await start();
  const admin = await t.as('admin');
  await admin.call('POST', '/api/roles', { name: 'Host', rank: 5, permissions: [], areaScoped: false });
  const roles = async () => (await admin.call('GET', '/api/users')).body.roles as { id: string; name: string }[];
  expect((await admin.call('DELETE', '/api/roles/admin')).status).toBe(409);
  expect((await admin.call('DELETE', '/api/roles/staff')).body.code).toBe('in_use');
  const host = (await roles()).find((r) => r.name === 'Host')!;
  expect((await admin.call('DELETE', `/api/roles/${host.id}`)).status).toBe(200);
  const before = await roles();
  seedRoles(t.db);
  expect(await roles()).toEqual(before);
});
