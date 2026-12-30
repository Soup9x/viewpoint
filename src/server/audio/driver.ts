import { isIPv4 } from 'node:net';
import type { AudioKind, AudioState } from '../../shared/types.ts';

/** The only thing the rest of Viewpoint knows about a speaker. One implementation per maker. */
export interface AudioDriver {
  /** Asks the speaker what it's doing. Throws when it doesn't answer. */
  read(): Promise<AudioState>;
  setVolume(volume: number): Promise<void>;
  setMuted(muted: boolean): Promise<void>;
  setPlaying(playing: boolean): Promise<void>;
}

/** A failure whose message is safe and useful to show. Anything else is shown as "No answer". */
export class AudioError extends Error {}

export const ANSWER_WITHIN = 4000;

/** Speakers are on the building's own network, so nothing else can be entered. */
export function localAddress(kind: AudioKind, address: string): boolean {
  const [host = '', port, ...rest] = address.split(':');
  if (rest.length || !isIPv4(host)) return false;
  // Multi-zone BluOS players use one port per zone.
  if (port !== undefined && !(kind === 'bluos' && /^110[0-3]\d$/.test(port))) return false;
  const [a, b] = host.split('.').map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
