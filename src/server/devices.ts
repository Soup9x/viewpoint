import type { Control } from '../shared/types.ts';

/**
 * The only two things the rest of Viewpoint knows about hardware. The simulator
 * below and the real TVs in `drivers/` both sit behind them.
 */
export interface TvDriver {
  setPower(on: boolean): Promise<void>;
  setInput(input: number): Promise<void>;
  /** Null means the device can't report back, as with IR. */
  read(): Promise<TvReading | null>;
  close?(): void;
}

export interface TvReading {
  power: boolean;
  /** The HDMI port, 0 for anything else, or null when a TV that is off doesn't say. */
  input: number | null;
  /** False when the TV went quiet after we turned it off, so "off" is only the last thing sent. */
  sure?: boolean;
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

/** The device answered but something else is wrong. The message follows its name, as in "Bar 1 didn't turn on". */
export class DeviceProblem extends Error {}

/** Stands in for a device nobody has connected. It never answers, so nothing about it can look real. */
const nothing = () => Promise.reject(new DeviceProblem("isn't connected yet"));
export const NOT_CONNECTED: TvDriver & BoxDriver = { setPower: nothing, setInput: nothing, play: nothing, read: nothing };

/** For the demo and tests only. Pretend hardware with realistic delays, one-way IR and devices that drop offline. */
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
