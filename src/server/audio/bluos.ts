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

/** Facts about this one player: its name, volume and mute. */
async function player(address: string): Promise<(name: string) => string | undefined> {
  const root = /<SyncStatus\s[^>]*>/.exec(await ask(address, '/SyncStatus'))?.[0];
  if (!root) throw new Error('Not a BluOS player');
  return (name) => new RegExp(`\\s${name}="([^"]*)"`).exec(root)?.[1];
}

export async function findBluos(address: string): Promise<FoundSpeaker[]> {
  return [{ ref: '', name: decode((await player(address))('name') ?? 'BluOS player') }];
}

export function bluosDriver(address: string): AudioDriver {
  return {
    async read() {
      // A grouped player's /Status repeats the main player's, volume included, so volume comes from /SyncStatus.
      const [own, status] = await Promise.all([player(address), ask(address, '/Status')]);
      const volume = Number(own('volume') ?? NaN);
      const state = element(status, 'state');
      if (Number.isNaN(volume) || !state) throw new Error('Unexpected BluOS status');
      return {
        volume: volume < 0 ? null : volume,
        muted: own('mute') === '1',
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
