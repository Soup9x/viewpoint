import type { Control } from '../shared/types.ts';

/**
 * The only two things the rest of Viewpoint knows about hardware. Phase 2 adds
 * one real driver per brand behind these same interfaces.
 */
export interface TvDriver {
  setPower(on: boolean): Promise<void>;
  setInput(input: number): Promise<void>;
  /** Null means the device can't report back, as with IR. */
  read(): Promise<{ power: boolean; input: number } | null>;
}

export interface BoxDriver {
  play(contentId: string): Promise<void>;
  read(): Promise<{ contentId: string | null } | null>;
}

export class NoAnswer extends Error {
  constructor() {
    super('No answer');
  }
}

/** Pretend hardware with realistic delays, one-way IR and devices that drop offline. */
export class Simulator {
  delay: number;
  private tvs = new Map<string, { power: boolean; input: number }>();
  private boxes = new Map<string, { contentId: string | null }>();
  private offline = new Set<string>();

  constructor(delay = 350) {
    this.delay = delay;
  }

  private async reach(id: string, control: Control): Promise<boolean> {
    if (this.delay) await new Promise((r) => setTimeout(r, this.delay * (0.6 + Math.random())));
    if (!this.offline.has(id)) return true;
    // An IR emitter flashes whether or not the device sees it, so nothing fails here.
    if (control === 'ir') return false;
    throw new NoAnswer();
  }

  tv(id: string, control: Control, initial: { power: boolean; input: number }): TvDriver {
    const real = this.tvs.get(id) ?? { ...initial };
    this.tvs.set(id, real);
    return {
      setPower: async (on) => {
        if (await this.reach(id, control)) real.power = on;
      },
      setInput: async (input) => {
        if (await this.reach(id, control)) real.input = input;
      },
      read: async () => {
        if (control === 'ir') return null;
        await this.reach(id, control);
        return { ...real };
      },
    };
  }

  box(id: string, control: Control, initial: { contentId: string | null }): BoxDriver {
    const real = this.boxes.get(id) ?? { ...initial };
    this.boxes.set(id, real);
    return {
      play: async (contentId) => {
        if (await this.reach(id, control)) real.contentId = contentId;
      },
      read: async () => {
        if (control === 'ir') return null;
        await this.reach(id, control);
        return { ...real };
      },
    };
  }

  setOffline(id: string, offline: boolean) {
    if (offline) this.offline.add(id);
    else this.offline.delete(id);
  }

  isOffline(id: string) {
    return this.offline.has(id);
  }

  /** Someone picks up the physical remote and presses the power button. */
  pressRemotePower(tvId: string) {
    const real = this.tvs.get(tvId);
    if (real) real.power = !real.power;
  }
}
