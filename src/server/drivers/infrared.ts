import { connect } from 'node:net';
import type { IrCodes } from '../../shared/types.ts';
import { DeviceProblem, type TvDriver } from '../devices.ts';
import { sleep } from './lan.ts';

/**
 * Infrared through a Global Caché gateway (iTach, Flex or Global Connect), using
 * its published protocol: https://www.globalcache.com/files/docs/api-gc-unifiedtcp.pdf
 */
const PORT = 4998;
const TIMEOUT = 4000;
/** A TV ignores its remote for a while after it's turned on. */
const STARTING = 12_000;

/**
 * Separate codes for on and off, and one per HDMI port. The power button on a normal
 * remote sends a toggle instead, which must never go in here: with no way to see the
 * TV, it would turn some on that should go off.
 */
const CODES: Record<IrCodes, { leader: [number, number]; on: number; off: number; hdmi: number[] }> = {
  // Arduino forum 1145086, and Harmony NG PR 5, which tested the inputs on a 2019 TV.
  samsung: { leader: [171, 171], on: 0xe0e09966, off: 0xe0e019e6, hdmi: [0xe0e09768, 0xe0e07d82, 0xe0e043bc, 0xe0e0a35c] },
  // Hisense's own "RS-232 and IR Protocol" document. It lists bytes lowest bit first: 04 FB 71 8E is 20DF8E71.
  hisense: { leader: [347, 173], on: 0x20df8e71, off: 0x20df4eb1, hdmi: [0x20df3ec1, 0x20dfbe41, 0x20df7e81, 0x20dffe01] },
  // Two independent lists agree on these. Neither has HDMI 4.
  roku: { leader: [342, 171], on: 0x57e36897, off: 0x57e318e7, hdmi: [0x57e3847b, 0x57e344bb, 0x57e3c43b] },
  // Tasmota's list for a 2016 TV. HDMI 4 is from GitLab snippet 1690600.
  lg: { leader: [342, 171], on: 0x20df23dc, off: 0x20dfa35c, hdmi: [0x20df738c, 0x20df33cc, 0x20df9768, 0x20df5ba4] },
};

/** On and off times, counted in cycles of the 38 kHz carrier. */
function pulses(leader: [number, number], code: number): number[] {
  const out: number[] = [...leader];
  for (let bit = 31; bit >= 0; bit--) out.push(22, (code >>> bit) & 1 ? 65 : 22);
  // The long pause at the end keeps repeats apart.
  return [...out, 22, 1700];
}

const lost = () => new DeviceProblem("wasn't reached, because its infrared sender didn't answer");

/** Sends one line and waits for the line that answers it. */
function talk(host: string, port: number, line: string, isAnswer: (reply: string) => boolean): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    const lines: string[] = [];
    let rest = '';
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      if (ok) resolve(lines);
      else reject(lost());
    };
    const timer = setTimeout(() => finish(false), TIMEOUT);
    socket.on('connect', () => socket.write(`${line}\r`));
    socket.on('error', () => finish(false));
    socket.on('close', () => finish(false));
    socket.on('data', (chunk) => {
      const parts = (rest + chunk.toString('latin1')).split(/[\r\n]+/);
      rest = parts.pop()!.slice(-200);
      for (const part of parts) {
        lines.push(part);
        if (isAnswer(part)) return finish(true);
      }
    });
  });
}

/** One gateway drives several TVs but only takes a few connections, so its commands go one at a time. */
const queues = new Map<string, Promise<unknown>>();
let nextId = 1;

export interface IrLink {
  protocol: 'ir';
  host: string;
  /** Which of the gateway's outputs is stuck to this TV. */
  output: number;
  codes: IrCodes;
}

export class InfraredTv implements TvDriver {
  private link: IrLink;
  private port: number;
  private on: boolean;
  private starting: number;
  private readyAt = 0;

  constructor(link: IrLink, on: boolean, { port = PORT, starting = STARTING } = {}) {
    this.link = link;
    this.on = on;
    this.port = port;
    this.starting = starting;
  }

  private send(code: number): Promise<void> {
    const { host, output, codes } = this.link;
    const turn = (queues.get(host) ?? Promise.resolve()).then(async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        const id = (nextId = (nextId % 65_000) + 1);
        // Sent three times over, because one flash is easily missed. Each code means one fixed state, so extras do no harm.
        const line = `sendir,1:${output},${id},38000,3,1,${pulses(CODES[codes].leader, code).join(',')}`;
        const reply = (await talk(host, this.port, line, (l) => /^(completeir|busyir|err|unknowncommand)/i.test(l))).at(-1)!;
        if (/^completeir/i.test(reply)) return;
        if (!/^busyir|IR008/i.test(reply)) throw new DeviceProblem("wasn't reached, because its infrared sender refused the command");
        await sleep(300);
      }
      throw new DeviceProblem("wasn't reached, because its infrared sender is busy");
    });
    const settled = turn.catch(() => {});
    queues.set(host, settled);
    void settled.then(() => { if (queues.get(host) === settled) queues.delete(host); });
    return turn;
  }

  async setPower(on: boolean) {
    await this.send(on ? CODES[this.link.codes].on : CODES[this.link.codes].off);
    if (on && !this.on) this.readyAt = Date.now() + this.starting;
    this.on = on;
  }

  async setInput(input: number) {
    const code = CODES[this.link.codes].hdmi[input - 1];
    if (code === undefined) throw new DeviceProblem(`has no infrared code for HDMI ${input}`);
    const wait = this.readyAt - Date.now();
    if (wait > 0) await sleep(wait);
    await this.send(code);
  }

  /** Infrared only goes one way. */
  async read() {
    return null;
  }
}

/** Makes sure there's a gateway there with infrared outputs, before anyone relies on it. */
export async function checkGateway(host: string, port = PORT) {
  const lines = await talk(host, port, 'getdevices', (l) => /^(endlistdevices|err|unknowncommand)/i.test(l)).catch(() => []);
  if (!lines.some((l) => /^device,/i.test(l))) throw new DeviceProblem("didn't answer");
  if (!lines.some((l) => /^device,1,\d+ IR/i.test(l))) throw new DeviceProblem('answered, but has no infrared outputs');
}
