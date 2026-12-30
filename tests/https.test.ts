import { afterAll, beforeAll, expect, test } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { get } from 'node:http';
import { request, type RequestOptions } from 'node:https';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCertificates, localHosts } from '../src/server/tls.ts';

const PORT = 8127;
const dir = mkdtempSync(join(tmpdir(), 'viewpoint-tls-'));
let server: ChildProcess;
let code = '';
let ca = '';

beforeAll(async () => {
  server = spawn(process.execPath, ['src/server/main.ts', '--port', String(PORT)], {
    env: { ...process.env, VIEWPOINT_DB: join(dir, 'v.db'), VIEWPOINT_HOSTS: '192.168.4.20,barserver,8.8.8.8' },
  });
  code = await new Promise<string>((resolve) => {
    let out = '';
    server.stdout!.on('data', (chunk) => {
      const found = /setup code: (\S+)/.exec((out += String(chunk)));
      if (found) resolve(found[1]!);
    });
  });
  ca = new X509Certificate(readFileSync(join(dir, 'keys', 'authority.pem'))).toString();
});
afterAll(() => {
  server.kill();
  rmSync(dir, { recursive: true, force: true });
});

const call = (path: string, options: RequestOptions = {}, body?: object) =>
  new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
    const req = request({ host: 'localhost', port: PORT, path, ca, agent: false, ...options }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text }));
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });

test('the certificate is trusted for the addresses staff use, and for nothing public', async () => {
  for (const servername of ['localhost', 'barserver.local', 'barserver.lan']) {
    expect((await call('/api/session', { servername })).status).toBe(200);
  }
  await expect(call('/api/session', { servername: 'example.com' })).rejects.toThrow();
  await expect(call('/api/session', { ca: [] })).rejects.toThrow();
  const leaf = new X509Certificate(readFileSync(join(dir, 'keys', 'server.pem')));
  expect(leaf.checkIP('192.168.4.20')).toBe('192.168.4.20');
  expect(leaf.checkIP('8.8.8.8')).toBeUndefined();
  expect(localHosts(['8.8.8.8', 'example.com', 'BAR', '10.1.2.3', 'fe80::1%eth0'])).toEqual(
    ['127.0.0.1', '10.1.2.3', '::1', 'localhost', 'viewpoint', 'bar.local', 'bar.lan'].sort(),
  );
});

test('nothing is served without encryption, only sent to https', async () => {
  const plain = await new Promise<{ status?: number; location?: string }>((resolve, reject) =>
    get({ host: 'localhost', port: PORT, path: '/api/session', agent: false }, (res) => {
      res.resume();
      resolve({ status: res.statusCode!, location: res.headers.location! });
    }).on('error', reject),
  );
  expect(plain).toEqual({ status: 307, location: `https://localhost:${PORT}/api/session` });

  const raw = (text: string) =>
    new Promise<string>((resolve) => {
      let out = '';
      const socket = connect(PORT, '127.0.0.1', () => socket.write(text));
      socket.on('data', (c) => (out += c)).on('close', () => resolve(out)).on('error', () => resolve(out));
    });
  expect(await raw('POST /api/login HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n')).toMatch(/^HTTP\/1\.1 400/);
  expect(await raw('GET / HTTP/1.1\r\nHost: evil.example/@\r\n\r\n')).not.toMatch(/location/i);
});

test('sign-in cookies can only travel encrypted', async () => {
  const headers = { 'x-viewpoint': '1', 'content-type': 'application/json' };
  const res = await call('/api/setup', { method: 'POST', headers }, { code, siteName: 'Test bar', name: 'Ada', username: 'ada', password: 'long-enough-1' });
  expect(res.status).toBe(200);
  const cookie = String(res.headers['set-cookie']);
  expect(cookie).toMatch(/^__Host-vp_session=/);
  for (const flag of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) expect(cookie).toContain(flag);
});

test('strict transport is only announced through a tunnel', async () => {
  expect((await call('/')).headers['strict-transport-security']).toBeUndefined();
  expect((await call('/', { headers: { 'cf-connecting-ip': '203.0.113.9' } })).headers['strict-transport-security']).toMatch(/max-age/);
});

test('anyone can fetch the certificate, but never a private key', async () => {
  const res = await call('/api/certificate');
  expect(res.body).toBe(ca);
  expect(res.body).not.toContain('PRIVATE');
  for (const file of ['authority.pem', 'server.pem', 'secrets.key']) expect(statSync(join(dir, 'keys', file)).mode & 0o077).toBe(0);
});

test('the authority stays the same, and only the certificate changes with the address', () => {
  const at = join(dir, 'again');
  const first = loadCertificates(at, ['10.0.0.5']);
  expect(loadCertificates(at, ['10.0.0.5'])).toEqual(first);
  const moved = loadCertificates(at, ['10.0.0.6']);
  expect(moved.ca).toBe(first.ca);
  expect(moved.cert).not.toBe(first.cert);
});

test('the server command lets an admin back in after losing everything', () => {
  const reset = (...args: string[]) =>
    spawnSync(process.execPath, ['src/server/reset-two-step.ts', ...args], { env: { ...process.env, VIEWPOINT_DB: join(dir, 'v.db') }, encoding: 'utf8' });
  expect(reset('nobody').status).toBe(1);
  const done = reset('ada');
  expect(done.stdout).toContain('Two-step sign-in is off for Ada');
  expect(done.status).toBe(0);
});
