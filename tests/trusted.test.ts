import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { X509Certificate, createHash, createPublicKey, verify, type JsonWebKey } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { request } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/server/app.ts';
import { Auth } from '../src/server/auth.ts';
import { openDb } from '../src/server/db.ts';
import { Simulator } from '../src/server/devices.ts';
import { Engine } from '../src/server/engine.ts';
import { DEMO_PASSWORD, seedDemo } from '../src/server/seed.ts';
import { buildingAddress, loadCertificates } from '../src/server/tls.ts';
import { Trusted, publicName, type TrustedOptions } from '../src/server/trusted.ts';
import type { TrustedAddress } from '../src/shared/types.ts';
import { start } from './helpers.ts';

const NAME = 'viewpoint.bar.example.com';
const TOKEN = 'made-up-cloudflare-token';
const dir = mkdtempSync(join(tmpdir(), 'viewpoint-trusted-'));
const file = (name: string) => join(dir, name);

/** Public DNS, as the pretend authority sees it. */
let dns: { id: string; name: string; value: string }[] = [];
let days = 90;
let orders = 0;
/** The pretend Let's Encrypt answers every request with an error. */
let down = false;
let server: Server;
let base = '';

/** A pretend Let's Encrypt and Cloudflare. It checks signatures, nonces and DNS like the real ones. */
beforeAll(async () => {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', file('ca.key'), '-out', file('ca.pem'), '-subj', '/CN=Pretend authority', '-days', '365'], { stdio: 'ignore' });
  const nonces = new Set<string>();
  let jwk: JsonWebKey = {};
  const order = { status: 'pending', auth: 'pending', error: undefined as object | undefined, cert: '' };
  const nonce = () => { const n = `n${Math.random()}`; nonces.add(n); return n; };

  server = createServer((req, res) => {
    let text = '';
    req.on('data', (c) => (text += c)).on('end', () => {
      const send = (status: number, body: unknown, headers = {}) =>
        res.writeHead(status, { 'replay-nonce': nonce(), ...headers }).end(typeof body === 'string' ? body : JSON.stringify(body));
      const url = new URL(req.url!, base);

      if (url.pathname.startsWith('/cf/')) {
        if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(403, { success: false, errors: [{ message: 'Invalid' }] });
        if (url.pathname === '/cf/zones') return send(200, { success: true, result: url.searchParams.get('name') === 'example.com' ? [{ id: 'z1' }] : [] });
        if (req.method === 'POST') {
          const { name, content } = JSON.parse(text) as { name: string; content: string };
          dns.push({ id: 'r1', name, value: content.replaceAll('"', '') });
          return send(200, { success: true, result: { id: 'r1' } });
        }
        dns = dns.filter((r) => !url.pathname.endsWith(r.id));
        return send(200, { success: true, result: {} });
      }

      if (down) return send(503, 'busy');
      if (url.pathname === '/dir') return send(200, { newNonce: `${base}/nonce`, newAccount: `${base}/account`, newOrder: `${base}/order` });
      if (url.pathname === '/nonce') return send(200, '');
      const jws = JSON.parse(text) as { protected: string; payload: string; signature: string };
      const head = JSON.parse(Buffer.from(jws.protected, 'base64url').toString()) as { nonce: string; url: string; jwk?: JsonWebKey; kid?: string };
      if (head.jwk) jwk = head.jwk;
      const key = createPublicKey({ key: jwk, format: 'jwk' });
      const good = verify('sha256', Buffer.from(`${jws.protected}.${jws.payload}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(jws.signature, 'base64url'));
      if (!good || head.url !== `${base}${req.url}`) return send(400, { detail: 'bad signature' });
      // The first nonce is always refused, so the retry is used every time.
      if (!nonces.delete(head.nonce) || (url.pathname === '/account' && nonces.size === 0)) return send(400, { type: 'urn:ietf:params:acme:error:badNonce' });
      const payload = jws.payload ? (JSON.parse(Buffer.from(jws.payload, 'base64url').toString()) as Record<string, unknown>) : null;
      const auth = () => ({ status: order.auth, challenges: [{ type: 'http-01', url: 'x', token: 'x', status: 'pending' }, { type: 'dns-01', url: `${base}/challenge`, token: 'tok', status: order.auth, error: order.error }] });
      const shown = () => ({ status: order.status, finalize: `${base}/finalize`, authorizations: [`${base}/auth`], certificate: `${base}/cert` });

      if (url.pathname === '/account') return send(200, {}, { location: `${base}/account/1` });
      if (head.kid !== `${base}/account/1`) return send(400, { detail: 'no account' });
      if (url.pathname === '/order' && payload) {
        orders++;
        Object.assign(order, { status: 'pending', auth: 'pending', error: undefined });
        return send(201, shown(), { location: `${base}/order` });
      }
      if (url.pathname === '/order') return send(200, shown());
      if (url.pathname === '/auth') return send(200, auth());
      if (url.pathname === '/challenge') {
        const { crv, kty, x, y } = jwk;
        const print = createHash('sha256').update(JSON.stringify({ crv, kty, x, y })).digest('base64url');
        const value = createHash('sha256').update(`tok.${print}`).digest('base64url');
        const ok = dns.some((r) => r.name === `_acme-challenge.${NAME}` && r.value === value);
        Object.assign(order, ok ? { auth: 'valid', status: 'ready' } : { auth: 'invalid', status: 'invalid', error: { detail: 'No TXT record found' } });
        return send(200, {});
      }
      if (url.pathname === '/finalize') {
        writeFileSync(file('csr.der'), Buffer.from((payload as { csr: string }).csr, 'base64url'));
        execFileSync('openssl', ['x509', '-req', '-inform', 'DER', '-in', file('csr.der'), '-CA', file('ca.pem'), '-CAkey', file('ca.key'), '-copy_extensions', 'copy', '-days', String(days), '-out', file('leaf.pem')], { stdio: 'ignore' });
        order.status = 'valid';
        return send(200, shown());
      }
      return send(200, readFileSync(file('leaf.pem'), 'utf8') + readFileSync(file('ca.pem'), 'utf8'));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  dns = [];
  days = 90;
  orders = 0;
  down = false;
  vi.useRealTimers();
});
afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

let made = 0;
function create(extra: Partial<TrustedOptions> = {}, at = `t${++made}`) {
  const log: string[] = [];
  const trusted = new Trusted({
    dir: join(dir, at), log: (what) => log.push(what), acme: `${base}/dir`, cloudflare: `${base}/cf`, settle: 0, pollEvery: 5,
    lookup: async (name) => dns.filter((r) => r.name === name).map((r) => r.value),
    ...extra,
  });
  loadCertificates(join(dir, at), []);
  return { trusted, log, at };
}
const settled = async (t: Trusted): Promise<TrustedAddress> => {
  await vi.waitFor(() => expect(t.view().working).toBe(false), { timeout: 5000, interval: 5 });
  return t.view();
};

test('with Cloudflare, the certificate arrives by itself and the DNS record is cleaned up', async () => {
  const { trusted, log, at } = create();
  trusted.start(`https://${NAME.toUpperCase()}:8080/`, 'cloudflare', TOKEN);
  const view = await settled(trusted);
  expect(view).toMatchObject({ name: NAME, problem: null, record: null, hasToken: true });
  expect(view.validUntil).toBeGreaterThan(Date.now() + 80 * 86_400_000);
  expect(dns).toEqual([]);
  expect(log.join()).toContain(`Got a trusted certificate for ${NAME}`);
  expect(JSON.stringify(view) + log.join()).not.toContain(TOKEN);
  expect(statSync(join(dir, at, 'trusted.json')).mode & 0o077).toBe(0);
  // A restart keeps it.
  expect(create({}, at).trusted.view()).toEqual(view);
});

test('renewal happens in the last third of the lifetime, and a failed one keeps the old certificate', async () => {
  const { trusted } = create();
  trusted.start(NAME, 'cloudflare', TOKEN);
  await settled(trusted);
  const context = trusted.contextFor(NAME);
  await trusted.tick();
  expect(orders).toBe(1);

  const { trusted: broken, log } = create({ cloudflare: 'http://127.0.0.1:9' });
  broken.start(NAME, 'cloudflare', TOKEN);
  expect((await settled(broken)).problem).toMatch(/can't reach 127\.0\.0\.1/);
  expect(log.join()).toContain('Could not get');
  const before = orders;
  await broken.tick();
  expect(orders).toBe(before);

  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61 * 86_400_000 });
  expect(trusted.contextFor(NAME)).toBe(context);
  expect(trusted.warning()).toBeNull();
  days = 200;
  await trusted.tick();
  expect(trusted.contextFor(NAME)).not.toBe(context);
  expect(trusted.view().validUntil).toBeGreaterThan(Date.now() + 100 * 86_400_000);
});

test('by hand: shows the record, waits until it is really there, then warns when it needs renewing', async () => {
  const { trusted } = create();
  trusted.start(NAME, 'manual');
  const { record } = await settled(trusted);
  expect(record!.name).toBe(`_acme-challenge.${NAME}`);
  await expect(trusted.check(false)).rejects.toThrow(/isn't visible/);
  expect(trusted.view().record).toEqual(record);

  dns.push({ id: 'x', ...record! });
  await trusted.check(false);
  expect((await settled(trusted)).validUntil).not.toBeNull();
  expect(trusted.warning()).toBeNull();
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61 * 86_400_000 });
  await trusted.tick();
  expect(orders).toBe(1);
  expect(trusted.warning()).toMatch(/runs out in 2\d days/);
  vi.setSystemTime(Date.now() + 60 * 86_400_000);
  expect(trusted.warning()).toMatch(/has run out/);
  expect(trusted.liveName()).toBeNull();
});

test('a refused check says why, and a wrong token says what it needs', async () => {
  const { trusted } = create();
  trusted.start(NAME, 'manual');
  await settled(trusted);
  await trusted.check(true);
  expect(await settled(trusted)).toMatchObject({ problem: expect.stringContaining('No TXT record found'), record: null, validUntil: null });
  trusted.start(NAME, 'cloudflare', 'wrong');
  expect((await settled(trusted)).problem).toMatch(/Zone Read and DNS Edit/);
  trusted.start('viewpoint.other.test', 'cloudflare', TOKEN);
  expect((await settled(trusted)).problem).toMatch(/no access to this domain/);
});

test('by hand: an outage or a restart in the middle keeps the same record', async () => {
  const { trusted, at } = create();
  trusted.start(NAME, 'manual');
  const { record } = await settled(trusted);
  dns.push({ id: 'x', ...record! });
  down = true;
  await trusted.check(false);
  expect(await settled(trusted)).toMatchObject({ record, problem: expect.stringContaining("isn't answering") });
  down = false;
  const { trusted: restarted } = create({}, at);
  expect(restarted.view().record).toEqual(record);
  await restarted.check(false);
  expect(await settled(restarted)).toMatchObject({ record: null, problem: null, validUntil: expect.any(Number) });
});

test('with Cloudflare, a restart in the middle picks up where it left off', async () => {
  const { trusted, at } = create({ settle: 60_000 });
  trusted.start(NAME, 'cloudflare', TOKEN);
  const { trusted: restarted } = create({}, at);
  expect(restarted.view()).toMatchObject({ name: NAME, validUntil: null, working: false });
  await restarted.tick();
  expect(restarted.view()).toMatchObject({ problem: null, validUntil: expect.any(Number) });
});

test('a failed renewal waits a few hours, tells the admin before time runs out, and recovers', async () => {
  const { trusted } = create();
  trusted.start(NAME, 'cloudflare', TOKEN);
  await settled(trusted);
  const context = trusted.contextFor(NAME);
  down = true;
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61 * 86_400_000 });
  await trusted.tick();
  expect(trusted.contextFor(NAME)).toBe(context);
  expect(trusted.view().problem).toMatch(/isn't answering/);
  expect(trusted.warning()).toBeNull();
  down = false;
  await trusted.tick();
  expect(orders).toBe(1);
  vi.setSystemTime(Date.now() + 12 * 86_400_000);
  expect(trusted.warning()).toMatch(/runs out in 1\d days/);
  days = 200;
  await trusted.tick();
  expect(trusted.contextFor(NAME)).not.toBe(context);
  expect([trusted.view().problem, trusted.warning()]).toEqual([null, null]);
});

test('a damaged file or a disk that is full never takes Viewpoint down', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { trusted, at } = create();
  for (const damage of ['', '{"name":"x"}', '{"account":"nonsense"}']) {
    writeFileSync(join(dir, at, 'trusted.json'), damage);
    const { trusted: next } = create({}, at);
    expect(next.view()).toMatchObject({ name: null, problem: expect.stringContaining('damaged') });
    expect(next.warning()).toContain('Setup');
    expect(existsSync(join(dir, at, 'trusted.json'))).toBe(false);
  }
  trusted.start(NAME, 'cloudflare', TOKEN);
  // From here on, nothing can be written.
  mkdirSync(join(dir, at, 'trusted.json.new'));
  await settled(trusted);
  expect(trusted.view().problem).not.toBeNull();
  expect(errors).toHaveBeenCalled();
  errors.mockRestore();
});

test('the address to point the name at is one other devices can reach', () => {
  expect(buildingAddress(['', 'barserver', '127.0.0.1', '169.254.3.4', '8.8.8.8', '192.168.1.20', '10.0.0.5'])).toBe('192.168.1.20');
  expect(buildingAddress(['barserver'])).toBeUndefined();
});

test('without its own certificates, such as in the demo, there is nothing to set up and no error', async () => {
  const t = await start();
  const admin = await t.as('admin');
  expect(await admin.call('GET', '/api/trusted-address')).toEqual({ status: 200, body: null });
  expect((await admin.call('POST', '/api/trusted-address', { name: NAME, method: 'manual' })).status).toBe(404);
  expect((await (await t.as('manager')).call('GET', '/api/trusted-address')).status).toBe(403);
});

test('only names a public authority could vouch for are accepted', () => {
  for (const bad of ['viewpoint', '192.168.1.20', 'tv.bar.local', 'a.b.lan', '*.example.com', 'a b.example.com', 'example.com/@evil', '']) {
    expect(() => publicName(bad), bad).toThrow();
  }
  expect(publicName(' https://Viewpoint.Example.com:8080/#setup ')).toBe('viewpoint.example.com');
});

test('only an admin with a password can change it, and the name gets the public certificate while others keep the local one', async () => {
  const db = openDb(':memory:');
  await seedDemo(db, new Auth(db));
  const engine = new Engine(db, new Simulator(0), { channels: false });
  const { trusted, at } = create();
  const certificates = loadCertificates(join(dir, at), []);
  const { app } = await buildApp({ db, engine, certificates, trusted });
  const signIn = async (username: string) => {
    const res = await app.inject({ method: 'POST', url: '/api/login', headers: { 'x-viewpoint': '1' }, payload: { username, password: DEMO_PASSWORD } });
    return Object.fromEntries(res.cookies.map((c) => [c.name, c.value]));
  };
  const body = { name: NAME, method: 'cloudflare', token: TOKEN };
  const send = (cookies: Record<string, string>, method: 'GET' | 'POST' | 'DELETE' = 'POST') =>
    app.inject({ method, url: '/api/trusted-address', cookies, headers: { 'x-viewpoint': '1' }, ...(method === 'POST' && { payload: body }) });
  expect((await send({})).statusCode).toBe(401);
  const manager = await signIn('manager');
  for (const method of ['GET', 'POST', 'DELETE'] as const) expect((await send(manager, method)).statusCode).toBe(403);
  const admin = await signIn('admin');
  const started = await send(admin);
  expect(started.statusCode).toBe(200);
  expect(started.body).not.toContain(TOKEN);
  await settled(trusted);

  const nameFor = async (cookies: Record<string, string>) =>
    ((await app.inject({ url: '/api/session', cookies })).json() as { trustedName: string | null }).trustedName;
  expect([await nameFor({}), await nameFor(manager)]).toEqual([null, NAME]);

  expect((await send(admin, 'GET')).json()).toMatchObject({ opened: false });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as AddressInfo;
  const visit = (servername: string, ca: string) =>
    new Promise<{ issuer: string; certificate: unknown }>((resolve, reject) =>
      request({ host: '127.0.0.1', port, path: '/api/session', servername, ca, agent: false, headers: { host: `${servername}:${port}` } }, (res) => {
        const issuer = new X509Certificate((res.socket as import('node:tls').TLSSocket).getPeerCertificate().raw).issuer;
        let text = '';
        res.on('data', (c) => (text += c)).on('end', () => resolve({ issuer, certificate: (JSON.parse(text) as { certificate: unknown }).certificate }));
      }).on('error', reject).end(),
    );
  expect(await visit(NAME, readFileSync(file('ca.pem'), 'utf8'))).toEqual({ issuer: 'CN=Pretend authority', certificate: null });
  expect((await send(admin, 'GET')).json()).toMatchObject({ opened: true });
  expect((await visit('localhost', certificates.ca)).certificate).toEqual({ fingerprint: certificates.fingerprint });
  await expect(visit('other.example.com', certificates.ca)).rejects.toThrow();

  expect((await send(admin, 'DELETE')).json()).toMatchObject({ name: null, hasToken: false, validUntil: null });
  await expect(visit(NAME, readFileSync(file('ca.pem'), 'utf8'))).rejects.toThrow();
  await app.close();
  db.close();
});
