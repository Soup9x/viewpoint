import type { ApplyResult, AudioChange, AudioKind, AudioState, AudioZoneRow, AudioZoneView, FoundSpeaker, NearbySpeaker, PresetSound } from '../../shared/types.ts';
import type { Actor } from '../auth.ts';
import { writeLog, type Db } from '../db.ts';
import { UserError } from '../errors.ts';
import { bluosDriver, findBluos } from './bluos.ts';
import { searchBluos, searchHeos } from './discover.ts';
import { AudioError, localAddress, type AudioDriver } from './driver.ts';
import { findHeos, heosDriver } from './heos.ts';
import { Sonos } from './sonos.ts';

interface Zone {
  row: AudioZoneRow;
  driver: AudioDriver;
  state: AudioState | null;
  online: boolean;
  error: string | null;
  pending: number;
  /** Goes up with every command, so an older reading can't replace a newer one. */
  version: number;
  /** The newest volume asked for. Older ones still waiting are skipped. */
  volumeAsk: number;
  nextRead: number;
  reading: boolean;
  queue: Promise<void>;
}

/** How to put one set of speakers back. */
export interface SoundUndo {
  zoneId: string;
  version: number;
  /** Filled in when the change is really sent. Null if the speakers have never answered. */
  before: AudioState | null;
}

/** Checks soon after a command, because some speakers report the old state for a moment. */
const RECHECK = 3000;

/** Everything Viewpoint does with speakers. Drivers are called from here and nowhere else. */
export class AudioEngine {
  readonly simulated: boolean;
  readonly sonos: Sonos;
  private db: Db;
  private zones = new Map<string, Zone>();
  private listeners = new Set<() => void>();
  private pretend = new Map<string, AudioState>();

  constructor(db: Db, { simulated = true, sonos = new Sonos(db) } = {}) {
    this.db = db;
    this.simulated = simulated;
    this.sonos = sonos;
    this.reload();
  }

  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed() {
    for (const fn of this.listeners) fn();
  }

  rows(): AudioZoneRow[] {
    return this.db
      .prepare('SELECT id, name, kind, area_id AS areaId, address, ref FROM audio_zones ORDER BY sort')
      .all() as unknown as AudioZoneRow[];
  }

  /** Reads the zones again after an edit. */
  reload() {
    const old = this.zones;
    this.zones = new Map(
      this.rows().map((row) => {
        const prev = old.get(row.id);
        if (prev && prev.row.kind === row.kind && prev.row.address === row.address && prev.row.ref === row.ref) {
          prev.row = row;
          return [row.id, prev];
        }
        const zone: Zone = {
          row, driver: this.driver(row), state: null, online: true, error: null,
          pending: 0, version: 0, volumeAsk: 0, nextRead: 0, reading: false, queue: Promise.resolve(),
        };
        return [row.id, zone];
      }),
    );
    this.changed();
  }

  private driver(row: AudioZoneRow): AudioDriver {
    if (this.simulated) return this.pretendDriver(row.id);
    if (row.kind === 'bluos') return bluosDriver(row.address);
    if (row.kind === 'heos') return heosDriver(row.address, row.ref);
    return this.sonos.driver(row.ref);
  }

  private pretendDriver(id: string): AudioDriver {
    const state = this.pretend.get(id) ?? { volume: 35, muted: false, playing: true };
    this.pretend.set(id, state);
    return {
      read: async () => ({ ...state }),
      setVolume: async (volume) => void (state.volume = volume),
      setMuted: async (muted) => void (state.muted = muted),
      setPlaying: async (playing) => void (state.playing = playing),
    };
  }

  /** The speakers at an address, for setup. */
  async find(kind: AudioKind, address: string): Promise<FoundSpeaker[]> {
    if (this.simulated) return [{ ref: '1', name: 'Practice speaker' }];
    try {
      if (kind === 'sonos') return await this.sonos.find();
      return await (kind === 'bluos' ? findBluos(address) : findHeos(address));
    } catch (err) {
      const why = err instanceof AudioError ? `${err.message}.` : 'Nothing answered. Check the address, and that the speaker is on.';
      throw new UserError(502, 'no_answer', why);
    }
  }

  /** Looks for speakers on this network. Sonos isn't here, because it's reached through its cloud. */
  async search(): Promise<NearbySpeaker[]> {
    const rows = this.rows();
    const nearby = (kind: AudioKind, address: string, s: FoundSpeaker): NearbySpeaker => ({
      ...s, kind, address,
      // Any HEOS address reaches every HEOS player, so the player's number is what counts.
      added: rows.some((r) => r.kind === kind && r.ref === s.ref && (kind === 'heos' || r.address === address)),
    });
    if (this.simulated) {
      return [
        nearby('bluos', '192.168.1.50', { ref: '', name: 'Practice Bluesound' }),
        nearby('heos', '192.168.1.60', { ref: '1', name: 'Practice HEOS' }),
      ];
    }
    const [bluos, heos] = await Promise.all([
      searchBluos().then((list) =>
        Promise.all(
          list.filter((a) => localAddress('bluos', a)).slice(0, 100).map((a) =>
            findBluos(a).then((s) => s.map((x) => nearby('bluos', a, x)), () => []),
          ),
        ),
      ),
      searchHeos().then(async (list) => {
        // One HEOS speaker answers for all of them, so stop at the first that does.
        for (const a of list.filter((x) => localAddress('heos', x)).slice(0, 5)) {
          const players = await findHeos(a).catch(() => []);
          if (players.length) return players.map((x) => nearby('heos', a, x));
        }
        return [];
      }),
    ]);
    return [...bluos.flat(), ...heos].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Checks one maker's speakers now instead of at their next turn. */
  recheck(kind: AudioKind) {
    for (const z of this.zones.values()) if (z.row.kind === kind) z.nextRead = 0;
    void this.poll();
  }

  private may(actor: Actor, zone: Zone) {
    if (!actor.permissions.includes('audio.control')) return false;
    return actor.areaIds === null || (zone.row.areaId !== null && actor.areaIds.includes(zone.row.areaId));
  }

  view(actor: Actor): AudioZoneView[] {
    return [...this.zones.values()].map((z) => ({
      id: z.row.id,
      name: z.row.name,
      kind: z.row.kind,
      areaId: z.row.areaId,
      state: z.state,
      online: z.online,
      busy: z.pending > 0,
      error: z.error,
      can: this.may(actor, z),
    }));
  }

  change(actor: Actor, id: string, change: AudioChange): Promise<void> {
    const zone = this.zones.get(id);
    if (!zone) throw new UserError(404, 'not_found', 'Those speakers no longer exist.');
    if (!this.may(actor, zone)) throw new UserError(403, 'forbidden', `Your role can't change ${zone.row.name}.`);
    const { volume, muted, playing } = change;
    if (volume !== undefined && zone.state && zone.state.volume === null) {
      throw new UserError(409, 'fixed', `${zone.row.name} has a fixed volume. Change it on the amplifier.`);
    }
    const steps: [what: string, run: () => Promise<void>][] = [];
    if (volume !== undefined) {
      const ask = ++zone.volumeAsk;
      steps.push([`volume to ${volume}`, async () => {
        if (ask === zone.volumeAsk) await zone.driver.setVolume(volume);
      }]);
    }
    if (muted !== undefined) steps.push([muted ? 'muted' : 'unmuted', () => zone.driver.setMuted(muted)]);
    if (playing !== undefined) steps.push([playing ? 'play' : 'pause', () => zone.driver.setPlaying(playing)]);
    if (!steps.length) throw new UserError(400, 'invalid', 'There was nothing to change.');

    return this.enqueue(actor, zone, steps.map((s) => s[0]).join(', '), async () => {
      for (const [, run] of steps) await run();
    });
  }

  private enqueue(actor: Actor, zone: Zone, what: string, run: () => Promise<void>): Promise<void> {
    writeLog(this.db, actor, `${zone.row.name}: ${what}`);
    zone.version++;
    zone.pending++;
    zone.queue = zone.queue.then(async () => {
      try {
        await run();
        zone.state = await zone.driver.read();
        zone.online = true;
        zone.error = null;
      } catch (err) {
        this.failed(zone, err);
        writeLog(this.db, null, `${zone.row.name}: ${zone.error}`, false);
        console.warn(`${zone.row.name}: ${zone.error}`, err instanceof AudioError ? undefined : err);
      } finally {
        zone.pending--;
        zone.nextRead = Date.now() + RECHECK;
        this.changed();
      }
    }).catch((err: unknown) => console.error(err));
    this.changed();
    return zone.queue;
  }

  /** Sets the sound part of a preset. Music isn't started or paused. */
  applySound(actor: Actor, items: PresetSound[]): { undo: SoundUndo[]; skipped: ApplyResult['skipped'] } {
    const undo: SoundUndo[] = [];
    const skipped: ApplyResult['skipped'] = [];
    for (const { zoneId, volume, muted } of items) {
      const zone = this.zones.get(zoneId);
      if (!zone) continue;
      if (!this.may(actor, zone)) {
        skipped.push({ screen: zone.row.name, reason: "your role can't change it" });
        continue;
      }
      const fixed = volume === null || zone.state?.volume === null;
      const entry: SoundUndo = { zoneId, version: 0, before: null };
      // Any slider change still waiting is older than this.
      zone.volumeAsk++;
      void this.enqueue(actor, zone, `${fixed ? '' : `volume to ${volume}, `}${muted ? 'muted' : 'unmuted'}`, async () => {
        entry.before = zone.state;
        // Volume first, so speakers never come back on at the old volume.
        if (!fixed) await zone.driver.setVolume(volume);
        await zone.driver.setMuted(muted);
      });
      entry.version = zone.version;
      undo.push(entry);
    }
    return { undo, skipped };
  }

  /** Puts back what `applySound` changed, unless someone changed it since. */
  undoSound(actor: Actor, entries: SoundUndo[]): { applied: number; skipped: ApplyResult['skipped'] } {
    let applied = 0;
    const skipped: ApplyResult['skipped'] = [];
    for (const entry of entries) {
      const zone = this.zones.get(entry.zoneId);
      if (!zone) continue;
      if (!this.may(actor, zone)) skipped.push({ screen: zone.row.name, reason: "your role can't change it" });
      else if (zone.version !== entry.version) skipped.push({ screen: zone.row.name, reason: 'someone changed it since' });
      else {
        applied++;
        void this.enqueue(actor, zone, 'volume and mute put back', async () => {
          // Read here, because the preset itself may still have been waiting its turn when Undo was pressed.
          const { before } = entry;
          if (!before) return;
          if (before.volume !== null) await zone.driver.setVolume(before.volume);
          await zone.driver.setMuted(before.muted);
        });
      }
    }
    return { applied, skipped };
  }

  private failed(zone: Zone, err: unknown) {
    zone.online = false;
    zone.error = err instanceof AudioError ? err.message : 'No answer';
  }

  /** When to check next, within what each maker asks for. */
  private nextCheck(kind: AudioKind, now: number): number {
    if (kind === 'heos') return now + 15_000;
    if (kind === 'bluos') return now + 30_000;
    // Sonos allows 20,000 requests a day. Use at most 15,000, so people's own commands always fit.
    const players = [...this.zones.values()].filter((z) => z.row.kind === 'sonos').length;
    const every = Math.max(60_000, ((players + 2) * 86_400_000) / 15_000);
    // On the same beat, so all Sonos speakers share one question about groups.
    return (Math.floor(now / every) + 1) * every;
  }

  /** Reads every speaker that's due, to catch changes made in the maker's own app. */
  async poll(now = Date.now()) {
    let changed = false;
    await Promise.all(
      [...this.zones.values()].map(async (zone) => {
        if (zone.pending || zone.reading || zone.nextRead > now) return;
        const { version } = zone;
        const before = JSON.stringify([zone.state, zone.online, zone.error]);
        zone.reading = true;
        zone.nextRead = this.nextCheck(zone.row.kind, now);
        try {
          const state = await zone.driver.read();
          if (zone.version !== version) return;
          Object.assign(zone, { state, online: true, error: null });
        } catch (err) {
          if (zone.version !== version) return;
          this.failed(zone, err);
        } finally {
          zone.reading = false;
        }
        if (JSON.stringify([zone.state, zone.online, zone.error]) !== before) changed = true;
      }),
    );
    if (changed) this.changed();
  }

  /** Resolves when every command sent so far has finished. */
  async idle() {
    await Promise.all([...this.zones.values()].map((z) => z.queue));
  }
}
