import WebSocket from 'ws';
import { DeviceProblem, NoAnswer } from '../devices.ts';
import { cleanMac, type Paired, type Protocol } from './lan.ts';
import { manifest } from './lg-manifest.ts';

interface Message {
  type?: string;
  id?: string;
  error?: string;
  payload?: Record<string, unknown>;
}

const TIMEOUT = 5000;
/** The TV takes its question away after two minutes. */
const PROMPT_WAIT = 125_000;
const OFF_STATES = ['Power Off', 'Suspend', 'Active Standby'];

/**
 * LG webOS TVs over the local connection LG's own phone apps use. Someone allows
 * it once on the TV, which hands back a key for next time.
 */
export class LgWebos implements Protocol {
  private host: string;
  private key: string | null;
  private ports: { secure: number; plain: number };
  private socket: WebSocket | null = null;
  private opening: Promise<WebSocket> | null = null;
  private waiting = new Map<string, (m: Message | null) => void>();
  private nextId = 1;
  private signed = true;
  private secure = true;
  private closed = false;

  constructor(host: string, key: string | null, ports = { secure: 3001, plain: 3000 }) {
    this.host = host;
    this.key = key;
    this.ports = ports;
  }

  private dial(secure: boolean): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      // LG TVs sign their own certificate, so there's nothing to check it against.
      const socket = new WebSocket(secure ? `wss://${this.host}:${this.ports.secure}` : `ws://${this.host}:${this.ports.plain}`, {
        rejectUnauthorized: false,
        handshakeTimeout: 3000,
        maxPayload: 1024 * 1024,
        perMessageDeflate: false,
      });
      socket.on('error', () => reject(new NoAnswer()));
      socket.on('open', () => resolve(socket));
      socket.on('close', () => {
        if (this.socket === socket) this.socket = null;
        for (const done of this.waiting.values()) done(null);
      });
      socket.on('message', (data) => {
        let message: Message;
        try {
          message = JSON.parse(String(data)) as Message;
        } catch {
          return;
        }
        this.waiting.get(message?.id ?? '')?.(message);
      });
    });
  }

  /** Older TVs only have the plain port and newer ones only the secure one, so try the one that worked last first. */
  private async reach(): Promise<WebSocket> {
    try {
      return await this.dial(this.secure);
    } catch {
      const socket = await this.dial(!this.secure);
      this.secure = !this.secure;
      return socket;
    }
  }

  private answer(id: string, wait: number): Promise<Message> {
    return new Promise((resolve, reject) => {
      const done = (m: Message | null) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        if (m) resolve(m);
        else reject(new NoAnswer());
      };
      const timer = setTimeout(() => done(null), wait);
      this.waiting.set(id, done);
    });
  }

  private register(socket: WebSocket): Promise<Message> {
    const reply = this.answer('register', TIMEOUT);
    socket.send(JSON.stringify({
      type: 'register',
      id: 'register',
      payload: { forcePairing: false, pairingType: 'PROMPT', manifest: manifest(this.signed), ...(this.key ? { 'client-key': this.key } : {}) },
    }));
    return reply;
  }

  private async open(asking: boolean): Promise<WebSocket> {
    const socket = await this.reach();
    try {
      let reply = await this.register(socket);
      if (reply.type === 'error') {
        this.signed = !this.signed;
        reply = await this.register(socket);
      }
      if (reply.type === 'response') {
        // The TV is now asking the person in front of it.
        if (!asking) throw new DeviceProblem('needs to be connected again in Setup');
        reply = await this.answer('register', PROMPT_WAIT);
      }
      if (reply.type !== 'registered') {
        if (asking) throw new DeviceProblem("wasn't allowed. Choose Yes or Allow on the TV when it asks");
        // A TV that is starting up refuses for a moment, even with a good key.
        throw new NoAnswer();
      }
      const key = reply.payload?.['client-key'];
      if (typeof key === 'string' && key) this.key = key;
      if (this.closed) throw new NoAnswer();
      this.socket = socket;
      return socket;
    } catch (err) {
      socket.terminate();
      throw err;
    }
  }

  private connected(): Promise<WebSocket> {
    if (this.socket?.readyState === WebSocket.OPEN) return Promise.resolve(this.socket);
    this.opening ??= this.open(false).finally(() => { this.opening = null; });
    return this.opening;
  }

  private async ask(uri: string, payload: object = {}): Promise<Message> {
    const socket = await this.connected();
    const id = `q${this.nextId++}`;
    const reply = this.answer(id, TIMEOUT);
    socket.send(JSON.stringify({ type: 'request', id, uri: `ssap://${uri}`, payload }));
    try {
      return await reply;
    } catch (err) {
      // A TV that lost power leaves the connection looking open.
      socket.terminate();
      throw err;
    }
  }

  async read() {
    const { type, payload = {} } = await this.ask('com.webos.service.tvpower/power/getPowerState');
    if (type !== 'error') {
      const doing = String(payload.processing ?? '').toLowerCase();
      const leaving = ['power off', 'active standby', 'suspend'].some((s) => doing.includes(s));
      if (OFF_STATES.includes(String(payload.state)) || leaving) return { power: false, input: null };
    }
    // Older TVs can't say whether they're on, but only show an app while they are.
    const app = String((await this.ask('com.webos.applicationManager/getForegroundAppInfo')).payload?.appId ?? '');
    if (type === 'error' && !app) return { power: false, input: null };
    const hdmi = /^com\.webos\.app\.hdmi(\d)$/.exec(app);
    return { power: true, input: hdmi ? Number(hdmi[1]) : 0 };
  }

  async power(on: boolean) {
    const socket = await this.connected();
    // A TV that is shutting down often doesn't answer, so `LanTv` checks the result instead.
    socket.send(JSON.stringify({ type: 'request', id: `q${this.nextId++}`, uri: `ssap://system/${on ? 'turnOn' : 'turnOff'}`, payload: {} }));
  }

  async input(hdmi: number) {
    await this.ask('tv/switchInput', { inputId: `HDMI_${hdmi}` });
  }

  close() {
    this.closed = true;
    this.socket?.terminate();
    this.socket = null;
  }

  /** Shows a question on the TV and waits for someone to answer it. */
  async pair(): Promise<Paired> {
    this.key = null;
    await this.open(true);
    if (!this.key) throw new DeviceProblem("didn't give Viewpoint a key. Try again");
    const network = (await this.ask('com.webos.service.connectionmanager/getinfo')).payload ?? {};
    const info = (await this.ask('system/getSystemInfo')).payload ?? {};
    const macs = ['wiredInfo', 'wifiInfo'].map((k) => cleanMac((network[k] as { macAddress?: unknown } | undefined)?.macAddress));
    return { secret: this.key, macs: macs.filter((m) => m !== null), model: `LG ${String(info.modelName ?? 'TV')}` };
  }
}
