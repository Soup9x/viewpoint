import { createSocket } from 'node:dgram';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { DeviceProblem, NoAnswer, type TvDriver, type TvReading } from '../devices.ts';

/** What one brand's network protocol can do. `LanTv` adds the waiting, waking and checking. */
export interface Protocol {
  read(): Promise<{ power: boolean; input: number | null }>;
  power(on: boolean): Promise<void>;
  input(hdmi: number): Promise<void>;
  close(): void;
}

/** What connecting to a TV for the first time gives back. */
export interface Paired {
  secret: string | null;
  macs: string[];
  model: string;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface LanOptions {
  macs?: string[];
  /** The last known state was off, so silence is expected. */
  asleep?: boolean;
  wake?: (macs: string[], host: string) => Promise<void>;
  step?: number;
  powerWait?: number;
  inputWait?: number;
}

/**
 * A real TV on the local network. A command counts as done only once the TV
 * reports the new state, because many TVs accept a command and then ignore it.
 */
export class LanTv implements TvDriver {
  private asleep: boolean;
  private host: string;
  private protocol: Protocol;
  private macs: string[];
  private wake: (macs: string[], host: string) => Promise<void>;
  private step: number;
  private powerWait: number;
  private inputWait: number;

  constructor(host: string, protocol: Protocol, options: LanOptions = {}) {
    this.host = host;
    this.protocol = protocol;
    this.macs = options.macs ?? [];
    this.asleep = options.asleep ?? false;
    this.wake = options.wake ?? wakeOnLan;
    this.step = options.step ?? 1000;
    this.powerWait = options.powerWait ?? 25_000;
    this.inputWait = options.inputWait ?? 10_000;
  }

  async read(): Promise<TvReading> {
    try {
      const seen = await this.protocol.read();
      this.asleep = !seen.power;
      return { ...seen, sure: true };
    } catch (err) {
      // Many TVs leave the network when they're off. That looks the same as being unplugged.
      if (err instanceof NoAnswer && this.asleep) return { power: false, input: null, sure: false };
      throw err;
    }
  }

  async setPower(on: boolean) {
    await (on ? this.turnOn() : this.turnOff());
  }

  private async turnOn() {
    let answered = false;
    const until = Date.now() + this.powerWait;
    do {
      try {
        if ((await this.protocol.read()).power) {
          this.asleep = false;
          return;
        }
        answered = true;
        await this.protocol.power(true);
      } catch (err) {
        if (!(err instanceof NoAnswer)) throw err;
      }
      // Sent every round: a sleeping TV can miss one, and an awake one ignores it.
      if (this.macs.length) await this.wake(this.macs, this.host).catch(() => {});
      await sleep(this.step);
    } while (Date.now() < until);
    throw answered ? new DeviceProblem("didn't turn on") : new NoAnswer();
  }

  private async turnOff() {
    const seen = await this.read();
    // On some TVs the off command is a toggle, so never send it to one that is already off.
    if (!seen.power) return;
    await this.protocol.power(false);
    const until = Date.now() + this.powerWait;
    do {
      await sleep(this.step);
      try {
        if ((await this.protocol.read()).power) continue;
      } catch (err) {
        if (!(err instanceof NoAnswer)) throw err;
      }
      this.asleep = true;
      return;
    } while (Date.now() < until);
    throw new DeviceProblem("didn't turn off");
  }

  async setInput(input: number) {
    let answered = false;
    const until = Date.now() + this.inputWait;
    do {
      try {
        await this.protocol.input(input);
        // A TV that is still starting up may drop the first try, so look twice before sending again.
        for (let i = 0; i < 2; i++) {
          if ((await this.protocol.read()).input === input) return;
          answered = true;
          await sleep(this.step);
        }
      } catch (err) {
        if (!(err instanceof NoAnswer)) throw err;
        await sleep(this.step);
      }
    } while (Date.now() < until);
    throw answered ? new DeviceProblem(`didn't switch to HDMI ${input}`) : new NoAnswer();
  }

  close() {
    this.protocol.close();
  }
}

const toInt = (ip: string) => ip.split('.').reduce((n, part) => ((n << 8) | Number(part)) >>> 0, 0);
const toIp = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');

/** Addresses only a local network uses, so a TV can't be set to something on the internet. */
export function isLocalAddress(ip: string): boolean {
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || ip.split('.').some((p) => Number(p) > 255 || String(Number(p)) !== p)) return false;
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** Accepts the usual ways of writing one. Null when it isn't one, or is empty. */
export function cleanMac(mac: unknown): string | null {
  const hex = typeof mac === 'string' ? mac.replace(/[:\-.\s]/g, '').toLowerCase() : '';
  return /^[0-9a-f]{12}$/.test(hex) && !/^0+$/.test(hex) ? hex.match(/../g)!.join(':') : null;
}

/** The server already knows the hardware address of anything it just talked to. Linux only. */
export async function macFromNeighbors(host: string): Promise<string | null> {
  const table = await readFile('/proc/net/arp', 'utf8').catch(() => '');
  const row = table.split('\n').map((l) => l.trim().split(/\s+/)).find((c) => c[0] === host);
  return cleanMac(row?.[3]);
}

/** Wakes a TV that is asleep on the network. Nothing answers, so the caller checks whether it worked. */
export async function wakeOnLan(macs: string[], host: string) {
  const targets = new Set(['255.255.255.255']);
  // A server with a separate network for the TVs must send it out on that one.
  for (const net of Object.values(networkInterfaces()).flat()) {
    if (net?.family !== 'IPv4' || net.internal) continue;
    const mask = toInt(net.netmask);
    if ((toInt(net.address) & mask) === (toInt(host) & mask)) targets.add(toIp((toInt(net.address) | ~mask) >>> 0));
  }
  const socket = createSocket('udp4');
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject);
      socket.bind(0, () => resolve());
    });
    socket.on('error', () => {});
    socket.setBroadcast(true);
    for (const mac of macs) {
      const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array<Buffer>(16).fill(Buffer.from(mac.replaceAll(':', ''), 'hex'))]);
      for (const target of targets) await new Promise<void>((done) => socket.send(packet, 9, target, () => done()));
    }
  } finally {
    socket.close();
  }
}
