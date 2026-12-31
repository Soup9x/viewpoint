import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { createServer as createTcp, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecureContext, TLSSocket } from 'node:tls';
import { WebSocketServer, type WebSocket } from 'ws';

/** Pretend TVs that speak each brand's real network protocol, on this computer only. */
export interface FakeTv {
  port: number;
  power: boolean;
  input: number;
  /** Everything the TV was told to do. */
  heard: string[];
  close(): Promise<void>;
}

/** Real TVs sign their own certificate, so these do too. Made fresh, never stored in the repo. */
export function selfSigned() {
  const dir = mkdtempSync(join(tmpdir(), 'viewpoint-tls-'));
  const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=tv', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

const listen = (server: Server) => new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as AddressInfo).port)));

export async function fakeLg(options: { tls?: ReturnType<typeof selfSigned>; refusesSigned?: boolean; allow?: boolean; noPowerState?: boolean } = {}) {
  const server = options.tls ? createHttps(options.tls) : createHttp();
  const wss = new WebSocketServer({ server });
  const tv = {
    port: await listen(server), power: true, input: 1, heard: [] as string[], keys: new Set<string>(),
    drop: () => { for (const c of wss.clients) c.terminate(); },
    close: async () => { tv.drop(); wss.close(); await new Promise((r) => server.close(r)); },
  };
  wss.on('connection', (socket: WebSocket) => {
    let registered = false;
    const send = (m: object) => socket.send(JSON.stringify(m));
    socket.on('message', (raw) => {
      const { type, id, uri, payload } = JSON.parse(String(raw));
      if (type === 'register') {
        const key = payload['client-key'] as string | undefined;
        if (options.refusesSigned && payload.manifest.signed) return send({ type: 'error', id, error: '403 invalid signature' });
        if (!key || !tv.keys.has(key)) {
          send({ type: 'response', id, payload: { pairingType: 'PROMPT', returnValue: true } });
          setTimeout(() => {
            if (options.allow === false) return send({ type: 'error', id, error: '403 User denied access' });
            tv.keys.add('key-1');
            registered = true;
            send({ type: 'registered', id, payload: { 'client-key': 'key-1' } });
          }, 10);
          return;
        }
        registered = true;
        return send({ type: 'registered', id, payload: { 'client-key': key } });
      }
      if (!registered) return send({ type: 'error', id, error: '401 insufficient permissions', payload: {} });
      const ok = (p: object = {}) => send({ type: 'response', id, payload: { returnValue: true, ...p } });
      switch (uri.replace('ssap://', '')) {
        case 'com.webos.service.tvpower/power/getPowerState':
          if (options.noPowerState) return send({ type: 'error', id, error: '404 no such service or method', payload: {} });
          return ok({ state: tv.power ? 'Active' : 'Active Standby' });
        case 'com.webos.applicationManager/getForegroundAppInfo':
          return ok({ appId: !tv.power ? '' : tv.input ? `com.webos.app.hdmi${tv.input}` : 'netflix' });
        case 'com.webos.service.connectionmanager/getinfo':
          return ok({ wiredInfo: { macAddress: 'AA:BB:CC:00:11:22' }, wifiInfo: {} });
        case 'system/getSystemInfo':
          return ok({ modelName: '55TEST' });
        case 'system/turnOff':
          tv.heard.push('off');
          // The real command is a toggle on some models.
          tv.power = !tv.power;
          return;
        case 'system/turnOn':
          tv.heard.push('on');
          tv.power = true;
          return ok();
        case 'tv/switchInput':
          tv.heard.push(payload.inputId);
          tv.input = Number(payload.inputId.replace('HDMI_', ''));
          return ok();
      }
      send({ type: 'error', id, error: '404 no such service or method', payload: {} });
    });
  });
  return tv;
}

export async function fakeSony(key: string) {
  const server = createHttp((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c)).on('end', () => {
      const { method, id, params } = JSON.parse(body);
      const reply = (data: object, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ id, ...data }));
      if (method === 'getPowerStatus') return reply({ result: [{ status: tv.power ? 'active' : 'standby' }] });
      if (req.headers['x-auth-psk'] !== key) return reply({ error: [403, 'Forbidden'] }, 403);
      if (method === 'getSystemInformation') return reply({ result: [{ model: 'FW-55TEST', macAddr: 'aa:bb:cc:00:11:33' }] });
      if (method === 'getPlayingContentInfo') return reply(tv.input ? { result: [{ uri: `extInput:hdmi?port=${tv.input}`, source: 'extInput:hdmi' }] } : { error: [7, 'Illegal State'] });
      tv.heard.push(`${method} ${JSON.stringify(params)}`);
      if (method === 'setPowerStatus') tv.power = params[0].status;
      if (method === 'setPlayContent') tv.input = Number(params[0].uri.split('port=')[1]);
      reply({ result: [] });
    });
  });
  const tv: FakeTv = {
    port: await listen(server), power: true, input: 1, heard: [],
    close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }),
  };
  return tv;
}

/** `pin` turns on the encrypted version of the protocol. */
export async function fakeSamsung({ id = 0, pin, tls }: { id?: number; pin?: string; tls?: ReturnType<typeof selfSigned> } = {}) {
  const codes = [0x21, 0x23, 0x31, 0x33];
  const talk = (socket: Socket) => {
    socket.on('data', (d) => {
      if (d[0] !== 0xaa || d[2] !== id) return;
      const [command, length] = [d[1]!, d[3]!];
      if (length) tv.heard.push(d.toString('hex'));
      if (command === 0x11 && length) tv.power = d[4] === 1;
      if (command === 0x14 && length) tv.input = codes.indexOf(d[4]!) + 1;
      const value = command === 0x11 ? [tv.power ? 1 : 0] : command === 0x14 ? [codes[tv.input - 1] ?? 0x60] : [...Buffer.from('QM55TEST')];
      const body = Buffer.from([0xff, id, value.length + 2, 0x41, command, ...value]);
      const out = Buffer.concat([Buffer.from([0xaa]), body, Buffer.from([body.reduce((n, b) => (n + b) & 255, 0)])]);
      // Real networks split packets wherever they like.
      socket.write(out.subarray(0, 3));
      setTimeout(() => socket.write(out.subarray(3)), 2);
    });
  };
  const sockets = new Set<Socket>();
  const server = createTcp((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    if (!pin) return talk(socket);
    socket.write('MDCSTART<<TLS>>');
    const secure = new TLSSocket(socket, { isServer: true, secureContext: createSecureContext(tls!) });
    secure.on('error', () => {});
    secure.once('data', (d) => {
      if (d.toString() !== pin) return secure.end('MDCAUTH<<FAIL:0x01>>');
      secure.write('MDCAUTH<<PASS>>');
      talk(secure);
    });
  });
  const tv: FakeTv = {
    port: await listen(server), power: true, input: 1, heard: [],
    close: () => new Promise((r) => { server.close(() => r()); for (const s of sockets) s.destroy(); }),
  };
  return tv;
}

/** A Global Caché infrared sender. `sent` holds each output and the 32-bit code that was flashed. */
export async function fakeSender({ busy = 0, outputs = 'IR' } = {}) {
  const sockets = new Set<Socket>();
  const server = createTcp((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    let text = '';
    socket.on('data', (d) => {
      text += d;
      if (!text.endsWith('\r')) return;
      const [command, output, id, frequency, repeat, offset, ...rest] = text.trim().split(',');
      text = '';
      if (command === 'getdevices') return socket.write(`device,0,0 ETHERNET\rdevice,1,3 ${outputs}\rendlistdevices\r`);
      const times = rest.map(Number);
      const valid = command === 'sendir' && Number(frequency) === 38000 && Number(repeat) <= 20 && Number(offset) === 1 && times.length === 68 && times.every((n) => n >= 4 && n <= 50000);
      if (!valid) return socket.write(`ERR_${output},001\r`);
      if (tv.busy-- > 0) return socket.write(`busyir,${output},${id}\r`);
      let code = 0;
      for (let i = 2; i < 66; i += 2) code = code * 2 + (times[i + 1]! > 40 ? 1 : 0);
      tv.sent.push(`${output} ${code.toString(16)}`);
      socket.write(`completeir,${output},${id}\r`);
    });
  });
  const tv = {
    port: await listen(server), sent: [] as string[], busy,
    close: () => new Promise<void>((r) => { server.close(() => r()); for (const s of sockets) s.destroy(); }),
  };
  return tv;
}
