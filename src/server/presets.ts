import type { ApplyResult, PresetItem, PresetSound } from '../shared/types.ts';
import type { AudioEngine, SoundUndo } from './audio/engine.ts';
import type { Actor } from './auth.ts';
import type { Engine } from './engine.ts';
import { UserError } from './errors.ts';

/** Presets set TVs and speakers together. Each engine still checks and queues its own part. */
export class Presets {
  private engine: Engine;
  private audio: AudioEngine;
  /** The sound part of each person's last undo step. */
  private sounds = new Map<string, { batchId: string; undo: SoundUndo[] }>();

  constructor(engine: Engine, audio: AudioEngine) {
    this.engine = engine;
    this.audio = audio;
  }

  use(actor: Actor, presetId: string, confirmAudio: boolean, resend = false): ApplyResult {
    const preset = this.engine.presets().find((p) => p.id === presetId);
    if (!preset) throw new UserError(404, 'not_found', 'That preset no longer exists.');
    return this.set(actor, preset, `Preset ${preset.name}`, confirmAudio, resend);
  }

  set(actor: Actor, { items, sound }: { items: PresetItem[]; sound: PresetSound[] }, label: string, confirmAudio: boolean, resend = false): ApplyResult {
    // The TVs go first, because they may stop to ask before anything is sent.
    const tvs = this.engine.applyItems(actor, items, label, confirmAudio, resend);
    const { undo, skipped: quiet } = this.audio.applySound(actor, sound);
    const skipped = [...tvs.skipped, ...quiet];
    const applied = tvs.applied + undo.length;
    if (!applied && skipped.length) {
      throw new UserError(403, 'not_applied', `Nothing changed. ${skipped[0]!.screen}: ${skipped[0]!.reason}.`);
    }
    const batchId = tvs.batchId ?? (undo.length ? this.engine.openBatch(actor, label) : null);
    if (batchId && undo.length) this.sounds.set(actor.id, { batchId, undo });
    return { batchId, applied, skipped };
  }

  undo(actor: Actor, batchId: string, confirmAudio: boolean): ApplyResult {
    const sound = this.sounds.get(actor.id);
    const entries = sound?.batchId === batchId ? sound.undo : [];
    const tvs = this.engine.undo(actor, batchId, confirmAudio, entries.length > 0);
    if (!entries.length) return tvs;
    this.sounds.delete(actor.id);
    const back = this.audio.undoSound(actor, entries);
    const skipped = [...tvs.skipped, ...back.skipped];
    const applied = tvs.applied + back.applied;
    if (!applied) {
      throw new UserError(409, 'too_late', skipped[0] ? `Not undone. ${skipped[0].screen}: ${skipped[0].reason}.` : 'Nothing to undo.');
    }
    return { batchId: null, applied, skipped };
  }
}
