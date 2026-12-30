import { X509Certificate, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { BlockList, createServer as createNetServer, isIP, type Server } from 'node:net';
import type { Server as HttpsServer } from 'node:https';
import { join } from 'node:path';

/**
 * Viewpoint makes its own certificates, because no public authority issues them for private addresses.
 * A real domain name can have a public one as well: see `trusted.ts`.
 *
 * The authority is created once per install and can only vouch for private addresses and local names.
 * That limit is part of the certificate, so a stolen key can't be used to imitate a real website.
 */

const DAY = 86_400_000;
const CA_DAYS = 3650;
/** Apple refuses anything over 825 days. */
const LEAF_DAYS = 397;
const RENEW_DAYS = 30;

// ---- Just enough DER to describe a certificate. All cryptography is Node's own. ----

const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const size: number[] = [];
  for (let n = body.length; n > 0; n = Math.floor(n / 256)) size.unshift(n % 256);
  const length = body.length < 128 ? [body.length] : [0x80 | size.length, ...size];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
};
const seq = (...parts: Buffer[]) => der(0x30, ...parts);
const octets = (b: Buffer) => der(0x04, b);
const bits = (b: Buffer, unused = 0) => der(0x03, Buffer.from([unused]), b);
const TRUE = der(0x01, Buffer.from([0xff]));
const integer = (b: Buffer) => der(0x02, b[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
const oid = (id: string) => {
  const [a = 0, b = 0, ...rest] = id.split('.').map(Number);
  const out = [a * 40 + b];
  for (const n of rest) {
    const group = [n & 0x7f];
    for (let v = n >>> 7; v > 0; v >>>= 7) group.unshift((v & 0x7f) | 0x80);
    out.push(...group);
  }
  return der(0x06, Buffer.from(out));
};
/** Both dates stay below 2050, where this short form ends. */
const time = (ms: number) => der(0x17, Buffer.from(`${new Date(ms).toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));
const commonName = (cn: string) => seq(der(0x31, seq(oid('2.5.4.3'), der(0x0c, Buffer.from(cn)))));
const extension = (id: string, value: Buffer, critical = false) => seq(oid(id), ...(critical ? [TRUE] : []), octets(value));
const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));

const spki = (key: KeyObject) => createPublicKey(key).export({ type: 'spki', format: 'der' });
/** The key bits are the last 65 bytes of a P-256 public key. */
const keyId = (key: KeyObject) => createHash('sha1').update(spki(key).subarray(-65)).digest();

function certificate(o: { subject: string; issuer: string; key: KeyObject; signer: KeyObject; days: number; extensions: Buffer[] }) {
  const now = Date.now();
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40;
  const body = seq(
    der(0xa0, integer(Buffer.from([2]))),
    integer(serial),
    ECDSA_SHA256,
    commonName(o.issuer),
    // A day of slack, for phones whose clock is behind.
    seq(time(now - DAY), time(now + (o.days - 1) * DAY)),
    commonName(o.subject),
    spki(o.key),
    der(0xa3, seq(...o.extensions)),
  );
  return new X509Certificate(seq(body, ECDSA_SHA256, bits(sign('sha256', body, o.signer))));
}

/** Asks a public authority for a certificate that covers one name. */
export function certificateRequest(host: string, key: KeyObject): Buffer {
  const names = extension('2.5.29.17', seq(der(0x82, Buffer.from(host))));
  const body = seq(
    integer(Buffer.from([0])),
    seq(),
    spki(key),
    der(0xa0, seq(oid('1.2.840.113549.1.9.14'), der(0x31, seq(names)))),
  );
  return seq(body, ECDSA_SHA256, bits(sign('sha256', body, key)));
}

// ---- Which addresses it may vouch for ----

const LOCAL_NAMES = ['localhost', 'viewpoint', 'local', 'lan', 'internal', 'home.arpa'];
const LOCAL_RANGES: [string, number][] = [
  ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['127.0.0.0', 8],
  // Used by private overlay networks.
  ['100.64.0.0', 10],
  ['fc00::', 7], ['fe80::', 10], ['::1', 128],
];
const local = new BlockList();
for (const [address, prefix] of LOCAL_RANGES) local.addSubnet(address, prefix, address.includes(':') ? 'ipv6' : 'ipv4');

const ipBytes = (ip: string) => {
  if (isIP(ip) === 4) return Buffer.from(ip.split('.').map(Number));
  const [head = '', tail = ''] = ip.split('::');
  const words = (s: string) => (s ? s.split(':') : []);
  const missing = 8 - words(head).length - words(tail).length;
  const all = [...words(head), ...(ip.includes('::') ? Array<string>(missing).fill('0') : []), ...words(tail)];
  return Buffer.from(all.flatMap((w) => [parseInt(w, 16) >> 8, parseInt(w, 16) & 0xff]));
};
const mask = (size: number, prefix: number) =>
  Buffer.from(Array.from({ length: size }, (_, i) => (0xff00 >> Math.max(0, Math.min(8, prefix - i * 8))) & 0xff));

/** A name that only means something inside a building, so no public authority will vouch for it. */
export const isLocalName = (host: string) => LOCAL_NAMES.some((n) => host === n || host.endsWith(`.${n}`));

/** Addresses and names a certificate can cover. Anything public is left out, because the authority isn't allowed to. */
export function localHosts(wanted: string[]): string[] {
  const out = new Set(['localhost', 'viewpoint', '127.0.0.1', '::1']);
  for (const raw of wanted) {
    const host = raw.trim().toLowerCase();
    const family = isIP(host);
    if (family) {
      if (!host.includes('%') && !host.includes('::ffff:') && local.check(host, family === 6 ? 'ipv6' : 'ipv4')) out.add(host);
    } else if (/^[a-z0-9-]{1,63}$/.test(host)) {
      out.add(`${host}.local`).add(`${host}.lan`);
    } else if (/^[a-z0-9.-]{1,253}$/.test(host) && isLocalName(host)) {
      out.add(host);
    }
  }
  return [...out].sort();
}

/** The first address other devices in the building could reach, leaving out this computer's own loopback. */
export const buildingAddress = (addresses: string[]) =>
  addresses.map((a) => a.trim()).find((a) => isIP(a) === 4 && !a.startsWith('127.') && !a.startsWith('169.254.') && local.check(a, 'ipv4'));

// ---- Files ----

export interface Certificates {
  key: string;
  cert: string;
  /** The authority's certificate. Not secret: devices install it to trust Viewpoint. */
  ca: string;
  /** Lets a person check that the authority they are about to trust is really this one. */
  fingerprint: string;
}

export const pem = (key: KeyObject) => key.export({ type: 'pkcs8', format: 'pem' }) as string;
export const newKey = () => generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;

/** Replaces a private file in one step, so a power cut can't leave half of one. */
export function save(file: string, text: string) {
  writeFileSync(`${file}.new`, text, { mode: 0o600, flush: true });
  renameSync(`${file}.new`, file);
}

/** Loads the certificates in `dir`, making or renewing them when needed. */
export function loadCertificates(dir: string, wanted: string[]): Certificates {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const caFile = join(dir, 'authority.pem');
  const leafFile = join(dir, 'server.pem');

  // Key and certificate share one file, so they can never be saved out of step.
  let caPem = existsSync(caFile) ? readFileSync(caFile, 'utf8') : '';
  if (!caPem || Date.parse(new X509Certificate(caPem).validTo) < Date.now() + LEAF_DAYS * DAY) {
    const key = newKey();
    const cn = `Viewpoint local ${randomBytes(3).toString('hex')}`;
    const subtree = (tag: number, value: Buffer) => seq(der(tag, value));
    const cert = certificate({
      subject: cn, issuer: cn, key, signer: key, days: CA_DAYS,
      extensions: [
        extension('2.5.29.19', seq(TRUE, integer(Buffer.from([0]))), true),
        extension('2.5.29.15', bits(Buffer.from([0x06]), 1), true),
        extension('2.5.29.14', octets(keyId(key))),
        extension('2.5.29.30', seq(der(0xa0,
          ...LOCAL_NAMES.map((n) => subtree(0x82, Buffer.from(n))),
          ...LOCAL_RANGES.map(([ip, prefix]) => {
            const address = ipBytes(ip);
            return subtree(0x87, Buffer.concat([address, mask(address.length, prefix)]));
          }),
        )), true),
      ],
    });
    caPem = pem(key) + cert.toString();
    save(caFile, caPem);
  }
  const ca = new X509Certificate(caPem);
  const caKey = createPrivateKey(caPem);

  const hosts = localHosts(wanted);
  const names = seq(...hosts.map((h) => (isIP(h) ? der(0x87, ipBytes(h)) : der(0x82, Buffer.from(h)))));
  /** Recorded beside the certificate, so a changed address leads to a new one. */
  const covers = `# ${hosts.join(' ')}\n`;
  let leafPem = existsSync(leafFile) ? readFileSync(leafFile, 'utf8') : '';
  const usable = () => {
    if (!leafPem.startsWith(covers)) return false;
    const leaf = new X509Certificate(leafPem);
    return Date.parse(leaf.validTo) > Date.now() + RENEW_DAYS * DAY && leaf.verify(ca.publicKey);
  };
  if (!usable()) {
    const key = newKey();
    const cert = certificate({
      subject: 'Viewpoint', issuer: ca.subject.replace(/^CN=/, ''), key, signer: caKey, days: LEAF_DAYS,
      extensions: [
        extension('2.5.29.19', seq(), true),
        extension('2.5.29.15', bits(Buffer.from([0x80]), 7), true),
        extension('2.5.29.37', seq(oid('1.3.6.1.5.5.7.3.1'))),
        extension('2.5.29.14', octets(keyId(key))),
        extension('2.5.29.35', seq(der(0x80, keyId(caKey)))),
        extension('2.5.29.17', names),
      ],
    });
    leafPem = covers + pem(key) + cert.toString();
    save(leafFile, leafPem);
  }
  return {
    key: pem(createPrivateKey(leafPem)),
    cert: new X509Certificate(leafPem).toString() + ca.toString(),
    ca: ca.toString(),
    fingerprint: ca.fingerprint256,
  };
}

// ---- One port for both ----

/**
 * Listens on one port. Encrypted connections go to the app. Anything else is only told to come back
 * over HTTPS, so old bookmarks keep working and nothing is ever served in the clear.
 */
export function secureFront(app: HttpsServer): Server {
  const redirect = createHttpServer((req, res) => {
    const host = req.headers.host ?? '';
    res.setHeader('Connection', 'close');
    if ((req.method === 'GET' || req.method === 'HEAD') && /^([a-z0-9.-]+|\[[0-9a-f:]+\])(:\d{1,5})?$/i.test(host) && req.url?.startsWith('/')) {
      res.writeHead(307, { Location: `https://${host}${req.url}` }).end();
    } else {
      res.writeHead(400, { 'Content-Type': 'text/plain' }).end('Use https:// to open Viewpoint.');
    }
  });
  const front = createNetServer((socket) => {
    const drop = () => socket.destroy();
    socket.on('error', drop);
    socket.setTimeout(10_000, drop);
    socket.once('data', (first) => {
      socket.pause();
      socket.setTimeout(0);
      socket.removeListener('timeout', drop);
      socket.unshift(first);
      // Every TLS connection starts with this byte, and no HTTP request does.
      (first[0] === 0x16 ? app : redirect).emit('connection', socket);
      process.nextTick(() => socket.resume());
    });
  });
  return front;
}
