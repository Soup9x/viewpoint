import { connect, type Socket } from 'node:net';
import { connect as connectTls, TLSSocket } from 'node:tls';
import { DeviceProblem, NoAnswer } from '../devices.ts';
import type { Paired, Protocol } from './lan.ts';

const POWER = 0x11;
const INPUT = 0x14;
const MODEL = 0x8a;
/** Input codes for HDMI 1 to 4. The second of each pair means the same port in PC mode, which is only ever reported. */
const HDMI: [set: number, pc: number][] = [[0x21, 0x22], [0x23, 0x24], [0x31, 0x32], [0x33, 0x34]];
const TLS_HELLO = 'MDCSTART<<TLS>>';
const TIMEOUT = 4000;

const checksum = (bytes: Buffer) => bytes.reduce((n, b) => (n + b) & 255, 0);

/** Hands out exactly as many bytes as asked for, or fails when the display goes quiet. */
class Reader {
  private data = Buffer.alloc(0);
  private ended = false;
  private notify: (() => void) | null = null;
  private socket: Socket;

  constructor(socket: Socket) {
    this.socket = socket;
    socket.on('data', this.onData);
    socket.on('error', this.onEnd);
    socket.on('close', this.onEnd);
  }

  private onData = (chunk: Buffer) => {
    this.data = Buffer.concat([this.data, chunk]);
    this.notify?.();
  };
  private onEnd = () => {
    this.ended = true;
    this.notify?.();
  };

  /** Lets the encrypted connection take over the same socket. */
  release() {
    this.socket.off('data', this.onData);
  }

  async take(count: number, wait = TIMEOUT): Promise<Buffer> {
    const until = Date.now() + wait;
    while (this.data.length < count) {
      const left = until - Date.now();
      if (this.ended || left <= 0) throw new NoAnswer();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.notify = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.notify = null;
    }
    const out = this.data.subarray(0, count);
    this.data = this.data.subarray(count);
    return out;
  }
}

const opened = (socket: Socket, event: 'connect' | 'secureConnect') =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { socket.destroy(); reject(new NoAnswer()); }, TIMEOUT);
    socket.once(event, () => { clearTimeout(timer); resolve(); });
    socket.once('error', () => { clearTimeout(timer); reject(new NoAnswer()); });
  });

/**
 * Samsung business displays over MDC, Samsung's published display protocol.
 * Samsung's home TVs don't have it.
 */
export class SamsungMdc implements Protocol {
  private host: string;
  private port: number;
  private displayId: number;
  private pin: string | null;
  /** Known not to use encryption, so there's no greeting to wait for. */
  private plain = false;
  private last: Promise<unknown> = Promise.resolve();

  /** `secret` is what `pair` returned: the display's ID, and its PIN when it has one. */
  constructor(host: string, secret: string | null, port = 1515) {
    const [id = '0', pin = ''] = (secret ?? '0:').split(':');
    this.host = host;
    this.port = port;
    this.displayId = Number(id);
    this.pin = pin || null;
  }

  /** Displays take one connection at a time, so everything waits its turn. */
  private exchange(command: number, data: number[] = []): Promise<Buffer | null> {
    const turn = this.last.then(() => this.send(command, data));
    this.last = turn.catch(() => {});
    return turn;
  }

  /** Null when the display understood the command but refused it. */
  private async send(command: number, data: number[]): Promise<Buffer | null> {
    let socket = connect({ host: this.host, port: this.port });
    try {
      await opened(socket, 'connect');
      let reader = new Reader(socket);
      const hello = this.plain ? null : await reader.take(TLS_HELLO.length, this.pin ? 2000 : 400).catch(() => null);
      if (hello?.toString('latin1') === TLS_HELLO) {
        if (!this.pin) throw new DeviceProblem('needs its PIN entered in Setup');
        reader.release();
        // Displays sign their own certificate, so there's nothing to check it against.
        socket = connectTls({ socket, rejectUnauthorized: false, minVersion: 'TLSv1' });
        await opened(socket, 'secureConnect');
        reader = new Reader(socket);
        socket.write(this.pin);
        if (!(await reader.take(15)).toString('latin1').startsWith('MDCAUTH<<PASS')) {
          throw new DeviceProblem('needs its PIN entered again in Setup');
        }
      }
      const body = Buffer.from([command, this.displayId, data.length, ...data]);
      socket.write(Buffer.concat([Buffer.from([0xaa]), body, Buffer.from([checksum(body)])]));
      const head = await reader.take(4);
      this.plain = head[0] === 0xaa && !(socket instanceof TLSSocket);
      if (head[0] !== 0xaa || head[1] !== 0xff) throw new NoAnswer();
      const rest = await reader.take(head[3]! + 1);
      const sum = checksum(Buffer.concat([head.subarray(1), rest.subarray(0, -1)]));
      if (rest.length < 3 || sum !== rest.at(-1) || rest[1] !== command) throw new NoAnswer();
      return rest[0] === 0x41 ? rest.subarray(2, -1) : null;
    } finally {
      socket.on('error', () => {});
      socket.destroy();
    }
  }

  async read() {
    const power = await this.exchange(POWER);
    if (!power?.length) throw new NoAnswer();
    if (power[0] !== 1) return { power: false, input: null };
    const code = (await this.exchange(INPUT))?.[0];
    return { power: true, input: HDMI.findIndex((pair) => pair.includes(code ?? 0)) + 1 };
  }

  async power(on: boolean) {
    await this.exchange(POWER, [on ? 1 : 0]);
  }

  async input(hdmi: number) {
    const code = HDMI[hdmi - 1];
    if (!code) throw new DeviceProblem(`has no HDMI ${hdmi}`);
    await this.exchange(INPUT, [code[0]]);
  }

  close() {}

  async pair(): Promise<Paired> {
    // Displays ship with ID 0 or 1, depending on the model.
    for (const id of [0, 1]) {
      this.displayId = id;
      try {
        await this.read();
      } catch (err) {
        if (err instanceof NoAnswer && id === 0) continue;
        throw err;
      }
      const model = await this.exchange(MODEL).catch(() => null);
      const name = model?.toString('latin1').replace(/[^\x20-\x7e]/g, '').trim();
      return { secret: `${id}:${this.pin ?? ''}`, macs: [], model: `Samsung ${name || 'display'}` };
    }
    throw new NoAnswer();
  }
}
