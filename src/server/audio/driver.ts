import type { AudioState } from '../../shared/types.ts';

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
