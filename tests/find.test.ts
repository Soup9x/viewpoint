import { createSocket, type Socket } from 'node:dgram';
import { createServer, type Server } from 'node:http';
import { createServer as createTcp, type AddressInfo } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { findTvs } from '../src/server/drivers/find.ts';
import { isLocalAddress } from '../src/server/drivers/lan.ts';

/** Pretend devices answering a search, each at its own address on this computer. */
const LG = 'urn:lge-com:service:webos-second-screen:1';
const SONY = 'urn:schemas-sony-com:service:ScalarWebAPI:1';
const SAMSUNG = 'urn:samsung.com:device:RemoteControlReceiver:1';
const open: { close(): unknown }[] = [];
afterEach(() => { for (const s of open.splice(0)) s.close(); });

interface Device { host: string; kind: string; xml?: string | null; location?: string }

async function network(devices: Device[]) {
  const read: string[] = [];
  const asked = new Set<string>();
  const answers: { socket: Socket; kind: string; location: string }[] = [];
  for (const { host, kind, xml, location } of devices) {
    const web: Server = createServer((_req, res) => {
      read.push(host);
      if (xml == null) res.writeHead(500);
      res.end(xml ?? '');
    });
    await new Promise<void>((r) => web.listen(0, host, r));
    const socket = createSocket('udp4');
    await new Promise<void>((r) => socket.bind(0, host, r));
    open.push(web, socket);
    answers.push({ socket, kind, location: location ?? `http://${host}:${(web.address() as AddressInfo).port}/description.xml` });
  }
  const ears = createSocket('udp4');
  open.push(ears);
  ears.on('message', (packet, from) => {
    const st = /^ST: (.*)\r$/m.exec(packet.toString())![1]!;
    asked.add(st);
    for (const a of answers) {
      // "ssdp:all" stands for a device that answers whatever was asked.
      if (a.kind !== st && a.kind !== 'ssdp:all') continue;
      a.socket.send(`HTTP/1.1 200 OK\r\nLocation: ${a.location}\r\nST: ${a.kind}\r\n\r\n`, from.port, from.address);
    }
  });
  await new Promise<void>((r) => ears.bind(0, '127.0.0.1', r));
  const find = (skip: string[] = [], mdcPort = 1, allowed: (host: string) => boolean = () => true) =>
    findTvs(new Set(skip), { allowed, mdcPort, search: { from: ['127.0.0.1'], target: '127.0.0.1', port: ears.address().port, time: 300 } });
  return { find, read, asked };
}

const about = (name: string, model: string, more = '') =>
  `<root><device><friendlyName>${name}</friendlyName><modelName>${model}</modelName>${more}</device></root>`;
const SCREEN = '<av:X_ScalarWebAPI_ServiceType>videoScreen</av:X_ScalarWebAPI_ServiceType>';

test('finds LG and Sony TVs with the names they give themselves', async () => {
  const { find } = await network([
    { host: '127.0.0.2', kind: LG, xml: about('[LG] Fish &amp; Chips TV', 'OLED55TEST') },
    { host: '127.0.0.3', kind: SONY, xml: about('BRAVIA', 'FW-55TEST', SCREEN) },
    { host: '127.0.0.4', kind: SONY, xml: about('Soundbar', 'HT-TEST', '<av:X_ScalarWebAPI_ServiceType>audio</av:X_ScalarWebAPI_ServiceType>') },
    { host: '127.0.0.5', kind: LG, xml: null },
  ]);
  expect(await find()).toEqual([
    { host: '127.0.0.3', name: 'BRAVIA', model: 'FW-55TEST', brand: 'sony', controllable: true },
    { host: '127.0.0.2', name: 'Fish & Chips TV', model: 'OLED55TEST', brand: 'lg', controllable: true },
    { host: '127.0.0.5', name: 'TV', model: '', brand: 'lg', controllable: true },
  ]);
});

test("tells Samsung's business displays from its home TVs", async () => {
  const { find } = await network([
    { host: '127.0.0.2', kind: SAMSUNG, xml: about('Lobby', 'QM55TEST') },
    { host: '127.0.0.3', kind: SAMSUNG, xml: about('Lounge', 'UN55TEST') },
  ]);
  const mdc = createTcp((s) => s.destroy());
  await new Promise<void>((r) => mdc.listen(0, '127.0.0.2', r));
  open.push(mdc);
  expect((await find([], (mdc.address() as AddressInfo).port)).map((tv) => [tv.name, tv.controllable])).toEqual([['Lobby', true], ['Lounge', false]]);
});

test('leaves boxes and connected TVs alone, and never follows an answer somewhere else', async () => {
  const { find, read, asked } = await network([
    { host: '127.0.0.2', kind: 'ssdp:all', xml: about('A box', 'BOX') },
    { host: '127.0.0.3', kind: LG, xml: about('Already connected', 'X') },
    { host: '127.0.0.4', kind: LG, xml: about('Real', 'X'), location: 'http://127.0.0.2:80/elsewhere.xml' },
  ]);
  expect((await find(['127.0.0.3'])).map((tv) => [tv.host, tv.name])).toEqual([['127.0.0.4', 'TV']]);
  expect(read).toEqual([]);
  // Asking for everything, or for media players in general, would reach the DIRECTV and Roku boxes.
  expect([...asked].every((kind) => /lge-com|sony-com|samsung\.com/.test(kind))).toBe(true);
});

test('answers from outside the local network are ignored', async () => {
  const { find, read } = await network([{ host: '127.0.0.2', kind: LG, xml: about('TV', 'X') }]);
  // This computer's own addresses aren't local network ones, so the real rule refuses them.
  expect(await find([], 1, isLocalAddress)).toEqual([]);
  expect(read).toEqual([]);
});
