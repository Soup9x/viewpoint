import type { AudioKind, AudioState } from '../../shared/types.ts';
import { isLocalAddress } from '../discover.ts';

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
  if (rest.length || !isLocalAddress(host)) return false;
  // Multi-zone BluOS players use one port per zone.
  return port === undefined || (kind === 'bluos' && /^110[0-3]\d$/.test(port));
}
