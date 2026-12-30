import type { FoundSpeaker } from '../../shared/types.ts';
import { ANSWER_WITHIN, type AudioDriver } from './driver.ts';

/**
 * Bluesound and other BluOS players, over the local network.
 * https://bluesoundprofessional.com/wp-content/uploads/2025/06/BluOS-Custom-Integration-API_v1.7.pdf
 */
async function ask(address: string, path: string): Promise<string> {
  const host = address.includes(':') ? address : `${address}:11000`;
  const res = await fetch(`http://${host}${path}`, { signal: AbortSignal.timeout(ANSWER_WITHIN), redirect: 'error' });
  if (!res.ok) throw new Error(`BluOS answered ${res.status}`);
  return res.text();
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ENTITIES[e]!);
const element = (xml: string, tag: string) => new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`).exec(xml)?.[1]?.trim();

export async function findBluos(address: string): Promise<FoundSpeaker[]> {
  const root = /<SyncStatus\s[^>]*>/.exec(await ask(address, '/SyncStatus'))?.[0];
  if (!root) throw new Error('Not a BluOS player');
  return [{ ref: '', name: decode(/\sname="([^"]*)"/.exec(root)?.[1] ?? 'BluOS player') }];
}

export function bluosDriver(address: string): AudioDriver {
  return {
    async read() {
      const xml = await ask(address, '/Status');
      const volume = Number(element(xml, 'volume') ?? NaN);
      const state = element(xml, 'state');
      if (Number.isNaN(volume) || !state) throw new Error('Unexpected BluOS status');
      return {
        volume: volume < 0 ? null : volume,
        muted: element(xml, 'mute') === '1',
        playing: ['play', 'stream', 'connecting'].includes(state),
      };
    },
    // tell_slaves=0 keeps a change to this one player, even when players are grouped in the BluOS app.
    async setVolume(volume) {
      await ask(address, `/Volume?level=${volume}&tell_slaves=0`);
    },
    async setMuted(muted) {
      await ask(address, `/Volume?mute=${muted ? 1 : 0}&tell_slaves=0`);
    },
    async setPlaying(playing) {
      await ask(address, playing ? '/Play' : '/Pause');
    },
  };
}
