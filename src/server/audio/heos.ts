import { connect, type Socket } from 'node:net';
import type { FoundSpeaker } from '../../shared/types.ts';
import { ANSWER_WITHIN, type AudioDriver } from './driver.ts';

interface Reply {
  heos: { command: string; result?: string; message?: string };
  payload?: unknown;
}

const CLOSE_AFTER = 60_000;

/**
 * One connection to a HEOS speaker, which answers for every HEOS player on the network.
 * Commands go one at a time, because replies carry no number to match them up.
 * HEOS CLI Protocol Specification: port 1255, a line out, a line of JSON back.
 */
class HeosLink {
  private address: string;
  private socket: Socket | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private buffer = '';
  private waiting: { command: string; done: (r: Reply) => void; fail: (e: Error) => void } | null = null;

  constructor(address: string) {
    this.address = address;
  }

  send(command: string, args: Record<string, string | number> = {}): Promise<Reply> {
    const job = this.queue.then(() => this.exchange(command, args));
    this.queue = job.catch(() => {});
    return job;
  }

  private async exchange(command: string, args: Record<string, string | number>): Promise<Reply> {
    const query = Object.entries(args).map(([k, v]) => `${k}=${v}`).join('&');
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise<Reply>((done, fail) => {
        timer = setTimeout(() => fail(new Error('HEOS did not answer')), ANSWER_WITHIN);
        this.waiting = { command, done, fail };
        this.open().write(`heos://${command}${query ? `?${query}` : ''}\r\n`);
      });
    } catch (err) {
      // A late reply on this connection could be mistaken for the next one, so start fresh.
      this.close();
      throw err;
    } finally {
      clearTimeout(timer);
      this.waiting = null;
    }
  }

  private open(): Socket {
    if (this.socket) return this.socket;
    const [host = '', port = '1255'] = this.address.split(':');
    const socket = connect({ host, port: Number(port) });
    this.socket = socket;
    this.buffer = '';
    socket.setEncoding('utf8');
    socket.setTimeout(CLOSE_AFTER, () => this.close());
    socket.unref();
    const lost = (err: Error) => {
      if (this.socket !== socket) return;
      this.close();
      this.waiting?.fail(err);
    };
    socket.on('error', lost);
    socket.on('close', () => lost(new Error('HEOS closed the connection')));
    socket.on('data', (chunk) => {
      if (this.socket === socket) this.receive(String(chunk));
    });
    return socket;
  }

  private close() {
    const socket = this.socket;
    this.socket = null;
    socket?.destroy();
  }

  private receive(chunk: string) {
    this.buffer += chunk;
    if (this.buffer.length > 1_000_000) return this.close();
    const lines = this.buffer.split(/\r?\n/);
    this.buffer = lines.pop() ?? '';
    for (const line of lines) {
      let reply: Reply;
      try {
        reply = JSON.parse(line) as Reply;
      } catch {
        continue;
      }
      if (!this.waiting || reply.heos?.command !== this.waiting.command) continue;
      // The speaker says this first when a command takes a while. The real answer follows.
      if (reply.heos.message?.startsWith('command under process')) continue;
      if (reply.heos.result === 'success') this.waiting.done(reply);
      else this.waiting.fail(new Error(`HEOS refused: ${reply.heos.message ?? ''}`));
    }
  }
}

const links = new Map<string, HeosLink>();
function link(address: string): HeosLink {
  let found = links.get(address);
  if (!found) links.set(address, (found = new HeosLink(address)));
  return found;
}

const value = (reply: Reply, key: string) => new URLSearchParams(reply.heos.message).get(key);

export async function findHeos(address: string): Promise<FoundSpeaker[]> {
  const players = async () => {
    const { payload } = await link(address).send('player/get_players');
    return (Array.isArray(payload) ? payload : []) as { pid: number; name: string }[];
  };
  let list = await players();
  if (!list.length) {
    // The first connection wakes the speaker's control service, which then looks for the others.
    await new Promise((r) => setTimeout(r, 1500));
    list = await players();
  }
  return list.map((p) => ({ ref: String(p.pid), name: String(p.name) }));
}

export function heosDriver(address: string, pid: string): AudioDriver {
  const send = (command: string, args: Record<string, string | number> = {}) => link(address).send(`player/${command}`, { pid, ...args });
  return {
    async read() {
      const volume = Number(value(await send('get_volume'), 'level') ?? NaN);
      const muted = value(await send('get_mute'), 'state') === 'on';
      const playing = value(await send('get_play_state'), 'state') === 'play';
      if (Number.isNaN(volume)) throw new Error('Unexpected HEOS volume');
      return { volume, muted, playing };
    },
    async setVolume(level) {
      await send('set_volume', { level });
    },
    async setMuted(muted) {
      await send('set_mute', { state: muted ? 'on' : 'off' });
    },
    async setPlaying(playing) {
      await send('set_play_state', { state: playing ? 'play' : 'pause' });
    },
  };
}
