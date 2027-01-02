import { randomBytes } from 'node:crypto';
import type {
  ApplyResult,
  Area,
  BoxKind,
  Brand,
  Change,
  Control,
  Fixture,
  PlanPicture,
  Preset,
  PresetItem,
  PresetSound,
  ScreenKind,
  ScreenView,
  Snapshot,
} from '../shared/types.ts';
import { BOX_LABEL } from '../shared/types.ts';
import type { Actor } from './auth.ts';
import { catalogAt, contentFits, describe } from './catalog.ts';
import { getSetting, newId, writeLog, type Db } from './db.ts';
import { DeviceProblem, NOT_CONNECTED, type BoxDriver, type Simulator, type TvDriver, type TvReading } from './devices.ts';
import type { TvLink, TvNetwork } from './drivers/index.ts';
import { UserError } from './errors.ts';
import { Vault } from './vault.ts';

const UNDO_WINDOW = 10 * 60_000;
/** How long "didn't turn on" stays up, so whoever pressed the button sees it. */
const PROBLEM_SHOWN = 30_000;

interface Tv {
  id: string;
  name: string;
  brand: Brand;
  control: Control;
  power: boolean;
  input: number;
  /** Where commands still on their way will leave it. Null when nothing is on its way. */
  aim: { power: boolean; input: number } | null;
  /** False when the state is only the last command sent. */
  sure: boolean;
  /** False until someone connects the real TV. Everything skips it until then. */
  connected: boolean;
  online: boolean;
  driver: TvDriver;
}

interface Box {
  id: string;
  kind: BoxKind;
  input: number;
  control: Control;
  contentId: string | null;
  aim: { contentId: string | null } | null;
  online: boolean;
  driver: BoxDriver;
}

interface Screen {
  id: string;
  name: string;
  areaId: string;
  x: number;
  y: number;
  kind: ScreenKind;
  houseAudio: boolean;
  tvs: Tv[];
  boxes: Box[];
  /** Goes up with every command, so undo can tell if someone changed the screen since. */
  version: number;
  pending: number;
  error: string | null;
  /** Keep showing the error until then, even if the TV answers again. */
  errorUntil: number;
  queue: Promise<void>;
}

interface Batch {
  id: string;
  userId: string;
  label: string;
  at: number;
  before: { item: PresetItem; version: number }[];
}

/** A change after checks: exactly what to send to which device. */
interface Plan {
  screen: Screen;
  power: { tv: Tv; on: boolean }[];
  box: Box | null;
  contentId: string | null;
}

/** What a device is heading for: checks made while a command is on its way must not use the old state. */
const ahead = <S,>(device: S & { aim: S | null }): S => device.aim ?? device;

const NOT_YET = "it isn't connected yet";
const connected = (screen: Screen) => screen.tvs.filter((t) => t.connected);

export class Engine {
  /** Pretend devices, in the demo and tests only. Null in a real install, where a TV nobody connected does nothing. */
  readonly sim: Simulator | null;
  /** Off: power and inputs only, and no box is ever contacted. */
  readonly channels: boolean;
  private db: Db;
  /** How to reach real TVs. Null in the demo. */
  readonly network: TvNetwork | null;
  private vault: Vault;
  private real = new Map<string, { link: string; driver: TvDriver }>();
  private screens = new Map<string, Screen>();
  private areas: Area[] = [];
  private fixtures: Fixture[] = [];
  private planPicture: PlanPicture | null = null;
  private batches = new Map<string, Batch>();
  private listeners = new Set<() => void>();

  /** Without a vault, connections to real TVs only last until a restart. */
  constructor(db: Db, sim: Simulator | null, { channels = false, network = null, vault = new Vault(randomBytes(32)) }: { channels?: boolean; network?: TvNetwork | null; vault?: Vault } = {}) {
    this.db = db;
    // There's no code for real boxes yet, only pretend ones.
    this.channels = channels && sim !== null;
    this.network = network;
    this.vault = vault;
    this.sim = sim;
    this.reload();
  }

  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  changed() {
    for (const fn of this.listeners) fn();
  }

  /** Keeps one driver per real TV for as long as its connection details stay the same. */
  private realDriver(tvId: string, link: TvLink, asleep: boolean): { driver: TvDriver; fresh: boolean } {
    const key = JSON.stringify(link);
    const old = this.real.get(tvId);
    if (old?.link === key) return { driver: old.driver, fresh: false };
    old?.driver.close?.();
    const driver = this.openDriver(tvId, link, asleep);
    this.real.set(tvId, { link: key, driver });
    return { driver, fresh: true };
  }

  private openDriver(tvId: string, link: TvLink, asleep: boolean): TvDriver {
    if (link.protocol === 'ir' || link.secret === null) return this.network!.driver(link, asleep);
    try {
      return this.network!.driver({ ...link, secret: this.vault.open(link.secret, tvId).toString() }, asleep);
    } catch {
      // The database was restored without its key file. Nothing is sent to the TV without its key.
      const locked = () => Promise.reject(new DeviceProblem('needs to be connected again in Setup'));
      return { read: locked, setPower: locked, setInput: locked };
    }
  }

  /** A TV's key or PIN, encrypted for the database. */
  sealTvSecret(tvId: string, secret: string | null): string | null {
    return secret === null ? null : this.vault.seal(Buffer.from(secret), tvId);
  }

  /** Reads the floor plan and devices again after an edit. */
  reload() {
    type Row = Record<string, string | number | null>;
    const all = (sql: string) => this.db.prepare(sql).all() as Row[];
    const old = this.screens;
    this.areas = all('SELECT * FROM areas ORDER BY y, x') as unknown as Area[];
    this.fixtures = all('SELECT id, kind, label, x, y, w, h FROM fixtures ORDER BY sort') as unknown as Fixture[];
    this.planPicture = JSON.parse(getSetting(this.db, 'planPicture') ?? 'null') as PlanPicture | null;
    const tvs = all('SELECT * FROM tvs ORDER BY sort');
    const links = new Map<string, TvLink>();
    if (this.network) {
      for (const l of all("SELECT l.* FROM tv_links l JOIN tvs t ON t.id = l.tv_id WHERE t.control = 'network'")) {
        links.set(l.tv_id as string, { protocol: l.protocol, host: l.host, secret: l.secret, macs: JSON.parse(l.macs as string) } as TvLink);
      }
      for (const l of all("SELECT l.* FROM ir_links l JOIN tvs t ON t.id = l.tv_id WHERE t.control = 'ir'")) {
        links.set(l.tv_id as string, { protocol: 'ir', host: l.host, output: l.output, codes: l.codes } as TvLink);
      }
    }
    for (const [id, { driver }] of this.real) {
      if (links.has(id)) continue;
      driver.close?.();
      this.real.delete(id);
    }
    const boxes = all('SELECT * FROM boxes ORDER BY sort');
    this.screens = new Map(
      all('SELECT * FROM screens ORDER BY y, x').map((r) => {
        const id = r.id as string;
        const prev = old.get(id);
        // Devices keep their identity, so a command that is on its way still lands on the right one.
        const screen: Screen = prev ?? {
          id, name: '', areaId: '', x: 0, y: 0, kind: 'single', houseAudio: false,
          version: 0, pending: 0, error: null, errorUntil: 0, queue: Promise.resolve(), tvs: [], boxes: [],
        };
        screen.name = r.name as string;
        screen.areaId = r.area_id as string;
        screen.x = r.x as number;
        screen.y = r.y as number;
        screen.kind = r.kind as ScreenKind;
        screen.houseAudio = r.house_audio === 1;
        screen.version++;
        screen.tvs = tvs
          .filter((t) => t.screen_id === id)
          .map((t) => {
            const tvId = t.id as string;
            const control = t.control as Control;
            const known = screen.tvs.find((x) => x.id === tvId) ?? {
              power: t.power === 1, input: t.input as number, aim: null, online: true, sure: false,
            };
            const link = links.get(tvId);
            const real = link && this.realDriver(tvId, link, t.power !== 1);
            // A real TV is only believed once it has answered.
            if (real?.fresh) Object.assign(known, { power: t.power === 1, input: t.input, sure: false, online: true });
            if (!real && this.sim) known.sure = control !== 'ir';
            // Nobody knows what this TV is doing, so don't say it's on.
            if (!real && !this.sim) Object.assign(known, { power: false, sure: false, online: true });
            return Object.assign(known, {
              id: tvId,
              name: t.name as string,
              brand: t.brand as Brand,
              control,
              connected: Boolean(real || this.sim),
              driver: real?.driver ?? this.sim?.tv(tvId, control, { power: known.power, input: known.input }) ?? NOT_CONNECTED,
            });
          });
        screen.boxes = boxes
          .filter((b) => b.screen_id === id)
          .map((b) => {
            const boxId = b.id as string;
            const control = b.control as Control;
            const known = screen.boxes.find((x) => x.id === boxId) ?? {
              contentId: b.content_id as string | null, aim: null, online: true,
            };
            return Object.assign(known, {
              id: boxId,
              kind: b.kind as BoxKind,
              input: b.input as number,
              control,
              driver: this.sim?.box(boxId, control, { contentId: known.contentId }) ?? NOT_CONNECTED,
            });
          });
        return [id, screen];
      }),
    );
    this.changed();
  }

  /** The floor plan picture, if this person may see it. */
  pictureFor(actor: Actor): PlanPicture | null {
    return this.planPicture?.shown || actor.permissions.includes('layout.edit') ? this.planPicture : null;
  }

  private areaAllowed(actor: Actor, screen: Screen) {
    return actor.areaIds === null || actor.areaIds.includes(screen.areaId);
  }

  private may(actor: Actor, screen: Screen, what: 'screens.change' | 'screens.power') {
    return (
      actor.permissions.includes(what) &&
      this.areaAllowed(actor, screen) &&
      (screen.kind === 'single' || actor.permissions.includes('group.control'))
    );
  }

  private activeBox(screen: Screen, state: (tv: Tv) => { power: boolean; input: number } = (tv) => tv): Box | null {
    // A group shares one feed, so any of its TVs answers for all of them.
    const tvs = connected(screen).map(state);
    const tv = tvs.find((t) => t.power) ?? tvs[0];
    return screen.boxes.find((b) => b.input === tv?.input) ?? null;
  }

  private capture(screen: Screen): PresetItem {
    const box = this.activeBox(screen, ahead);
    return {
      screenId: screen.id,
      on: screen.tvs.filter((t) => ahead(t).power).map((t) => t.id),
      boxId: box?.id ?? null,
      contentId: box ? ahead(box).contentId : null,
    };
  }

  snapshot(actor: Actor): Snapshot {
    const now = Date.now();
    const catalog = catalogAt(now);
    const screens: ScreenView[] = [...this.screens.values()].map((s) => ({
      id: s.id,
      name: s.name,
      areaId: s.areaId,
      x: s.x,
      y: s.y,
      kind: s.kind,
      houseAudio: s.houseAudio,
      tvs: s.tvs.map((t) => ({
        id: t.id,
        name: t.name,
        brand: t.brand,
        control: t.control,
        power: t.power,
        sure: t.sure,
        connected: t.connected,
        online: t.online,
      })),
      boxes: s.boxes.map((b) => ({
        id: b.id,
        kind: b.kind,
        input: b.input,
        control: b.control,
        online: b.online,
        sure: b.control !== 'ir',
        playing: this.channels ? describe(catalog, b.contentId) : null,
      })),
      activeBoxId: this.activeBox(s)?.id ?? null,
      inputSure: connected(s).every((t) => t.sure),
      busy: s.pending > 0,
      error: s.error,
      can: {
        change: connected(s).length > 0 && this.may(actor, s, 'screens.change'),
        power: connected(s).length > 0 && this.may(actor, s, 'screens.power'),
      },
    }));
    const batch = this.batches.get(actor.id);
    return {
      siteName: getSetting(this.db, 'siteName') ?? 'Viewpoint',
      demo: this.sim !== null,
      channels: this.channels,
      now,
      areas: this.areas,
      fixtures: this.fixtures,
      picture: this.pictureFor(actor),
      screens,
      presets: this.presets(),
      catalog: this.channels ? catalog : { channels: [], events: [] },
      undo: batch && now - batch.at < UNDO_WINDOW ? { batchId: batch.id, label: batch.label } : null,
    };
  }

  presets(): Preset[] {
    const rows = this.db.prepare('SELECT * FROM presets ORDER BY sort, name').all() as {
      id: string;
      name: string;
      items: string;
      sound: string;
    }[];
    return rows.map((r) => ({
      id: r.id, name: r.name, items: JSON.parse(r.items) as PresetItem[], sound: JSON.parse(r.sound) as PresetSound[],
    }));
  }

  /** Every TV off, whatever has been added since. */
  allOff(): PresetItem[] {
    return [...this.screens.keys()].map((screenId) => ({ screenId, on: [], boxId: null, contentId: null }));
  }

  /** The current picture as preset items. Events end, so only channels are kept. A TV that isn't connected has no picture to keep. */
  capturePreset(screenIds: string[]): PresetItem[] {
    return screenIds.flatMap((id) => {
      const screen = this.screens.get(id);
      if (!screen || !connected(screen).length) return [];
      const item = this.capture(screen);
      return [{ ...item, contentId: this.channels && item.contentId?.startsWith('ch:') ? item.contentId : null }];
    });
  }

  /** Checks one change. Returns the plan, or the reason it can't be done. */
  private plan(actor: Actor, change: Change): Plan | { screen: string; reason: string } {
    const screen = this.screens.get(change.screenId);
    if (!screen) return { screen: 'A removed TV', reason: 'it no longer exists' };
    const no = (reason: string) => ({ screen: screen.name, reason });

    const wantsPicture = change.boxId !== undefined || change.contentId !== undefined;
    if (wantsPicture && !this.may(actor, screen, 'screens.change')) return no("your role can't change it");
    if (change.power !== undefined && !this.may(actor, screen, 'screens.power')) {
      return no("your role can't turn it on or off");
    }

    let box: Box | null = null;
    if (change.boxId !== undefined) {
      box = screen.boxes.find((b) => b.id === change.boxId) ?? null;
      if (!box) return no("it doesn't have that box");
    }
    const contentId = change.contentId ?? null;
    if (contentId) {
      if (!this.channels) return no('channel control is turned off');
      box ??= screen.boxes.find((b) => contentFits(contentId, b.kind)) ?? null;
      if (!box || !contentFits(contentId, box.kind)) return no("it doesn't have the right box");
      const playing = describe(catalogAt(Date.now()), contentId);
      if (!playing) return no("that channel isn't available");
      if (playing.ended) return no("that event isn't live");
    }

    const asked = change.tvIds ? screen.tvs.filter((t) => change.tvIds!.includes(t.id)) : screen.tvs;
    const targets = asked.filter((t) => t.connected);
    if (asked.length && !targets.length) return no(NOT_YET);
    let power: Plan['power'] = [];
    if (change.power !== undefined) {
      power = targets.map((tv) => ({ tv, on: change.power! }));
    } else if (wantsPicture && connected(screen).every((t) => !ahead(t).power)) {
      if (!this.may(actor, screen, 'screens.power')) return no("it's off, and your role can't turn it on");
      power = connected(screen).map((tv) => ({ tv, on: true }));
    }
    if (!power.length && !box) return no('there was nothing to change');
    return { screen, power, box, contentId };
  }

  /** The 4 shared TVs can feed the building's speakers, so ask before changing them. */
  private checkAudio(plans: Plan[], confirmed: boolean) {
    const loud = plans.find((p) => p.screen.houseAudio && (p.box || p.power.some((x) => !x.on)));
    if (loud && !confirmed) {
      throw new UserError(
        409,
        'confirm_audio',
        `${loud.screen.name} can feed the speakers around the building. Changing it may change what everyone hears.`,
      );
    }
  }

  apply(actor: Actor, changes: Change[], confirmAudio: boolean): ApplyResult {
    const { plans, skipped } = this.planAll(actor, changes);
    if (!plans.length) {
      const first = skipped[0];
      throw new UserError(403, 'not_applied', first ? `${first.screen} didn't change: ${first.reason}.` : 'Nothing to change.');
    }
    return this.run(actor, plans, skipped, this.label(plans), confirmAudio);
  }

  /** Sets TVs to a saved picture. See `Presets`, which adds the sound. */
  applyItems(actor: Actor, items: PresetItem[], label: string, confirmAudio: boolean, resend = false): ApplyResult {
    const { plans, skipped } = this.planItems(actor, items, resend);
    return this.run(actor, plans, skipped, label, confirmAudio);
  }

  /** An undo step with no TVs in it, for a preset that only changed the sound. */
  openBatch(actor: Actor, label: string): string {
    const batch: Batch = { id: newId('b'), userId: actor.id, label, at: Date.now(), before: [] };
    this.batches.set(actor.id, batch);
    this.changed();
    return batch.id;
  }

  /** `more`: something besides TVs will be undone too, so it's fine if no TV changes. */
  undo(actor: Actor, batchId: string, confirmAudio: boolean, more = false): ApplyResult {
    const batch = this.batches.get(actor.id);
    if (!batch || batch.id !== batchId || Date.now() - batch.at > UNDO_WINDOW) {
      throw new UserError(409, 'too_late', "That change can't be undone any more.");
    }
    const fresh: PresetItem[] = [];
    const moved: ApplyResult['skipped'] = [];
    for (const { item, version } of batch.before) {
      const screen = this.screens.get(item.screenId);
      if (screen && screen.version !== version) moved.push({ screen: screen.name, reason: 'someone changed it since' });
      else fresh.push(item);
    }
    const { plans, skipped } = this.planItems(actor, fresh);
    const all = [...moved, ...skipped];
    if (!plans.length && !more) {
      const why = all[0];
      throw new UserError(409, 'too_late', why ? `Not undone. ${why.screen}: ${why.reason}.` : 'Nothing to undo.');
    }
    this.checkAudio(plans, confirmAudio);
    this.batches.delete(actor.id);
    this.send(actor, plans, `Undid: ${batch.label}`);
    return { batchId: null, applied: plans.length, skipped: all };
  }

  private planAll(actor: Actor, changes: Change[]) {
    const plans: Plan[] = [];
    const skipped: ApplyResult['skipped'] = [];
    for (const change of changes) {
      const result = this.plan(actor, change);
      if ('power' in result) plans.push(result);
      else skipped.push(result);
    }
    return { plans, skipped };
  }

  /**
   * Turns saved pictures into plans. Used by presets, schedules and undo.
   * `resend` also sends power to TVs that seem right already but can't confirm it, for when nobody is there to look.
   */
  private planItems(actor: Actor, items: PresetItem[], resend = false) {
    const plans: Plan[] = [];
    const skipped: ApplyResult['skipped'] = [];
    for (const item of items) {
      const screen = this.screens.get(item.screenId);
      if (!screen) continue;
      if (screen.tvs.length && !connected(screen).length) {
        skipped.push({ screen: screen.name, reason: NOT_YET });
        continue;
      }
      const power = connected(screen).map((tv) => ({ tv, on: item.on.includes(tv.id) })).filter((p) => p.on !== ahead(p.tv).power || (resend && !(p.tv.sure && p.tv.online)));
      const box = screen.boxes.find((b) => b.id === item.boxId) ?? null;
      const on = item.on.length > 0;
      const live = this.channels && item.contentId ? describe(catalogAt(Date.now()), item.contentId) : null;
      const contentId = box && live && !live.ended ? item.contentId : null;
      const picture = on && box ? { box, contentId } : { box: null, contentId: null };
      if (!power.length && !picture.box) continue;
      if (power.length && !this.may(actor, screen, 'screens.power')) {
        skipped.push({ screen: screen.name, reason: "your role can't turn it on or off" });
      } else if (picture.box && !this.may(actor, screen, 'screens.change')) {
        skipped.push({ screen: screen.name, reason: "your role can't change it" });
      } else {
        plans.push({ screen, power, ...picture });
      }
    }
    return { plans, skipped };
  }

  private run(actor: Actor, plans: Plan[], skipped: ApplyResult['skipped'], label: string, confirmAudio: boolean): ApplyResult {
    this.checkAudio(plans, confirmAudio);
    // The same screen can appear twice; undo needs its state from before the first one.
    const before = new Map(plans.map((p) => [p.screen.id, this.capture(p.screen)]));
    this.send(actor, plans, label);
    const batch: Batch = {
      id: newId('b'),
      userId: actor.id,
      label,
      at: Date.now(),
      before: [...before.values()].map((item) => ({ item, version: this.screens.get(item.screenId)!.version })),
    };
    if (plans.length) this.batches.set(actor.id, batch);
    this.changed();
    return { batchId: plans.length ? batch.id : null, applied: plans.length, skipped };
  }

  private label(plans: Plan[]): string {
    const names = plans.map((p) => p.screen.name);
    const where = names.length > 3 ? `${names.length} screens` : names.join(', ');
    const first = plans[0]!;
    if (first.contentId) return `${describe(catalogAt(Date.now()), first.contentId)!.title} on ${where}`;
    if (first.box) return `${BOX_LABEL[first.box.kind]} on ${where}`;
    const on = first.power[0]?.on;
    if (first.screen.kind === 'group' && first.power.length < first.screen.tvs.length) {
      return `${first.power.map((p) => p.tv.name).join(', ')} turned ${on ? 'on' : 'off'}`;
    }
    return `${where} turned ${on ? 'on' : 'off'}`;
  }

  private send(actor: Actor, plans: Plan[], label: string) {
    if (plans.length) writeLog(this.db, actor, label);
    for (const plan of plans) {
      const { screen } = plan;
      screen.version++;
      screen.pending++;
      screen.error = null;
      screen.errorUntil = 0;
      this.aim(plan);
      // One command at a time per screen, so two people can't interleave input and channel.
      screen.queue = screen.queue.then(() => this.step(plan));
    }
    this.changed();
  }

  /** Notes where a command will leave each device, for whatever is asked before it finishes. */
  private aim({ screen, power, box, contentId }: Plan) {
    for (const tv of screen.tvs) {
      const { power: on, input } = ahead(tv);
      tv.aim = { power: power.find((p) => p.tv === tv)?.on ?? on, input };
    }
    const feed = box ?? (screen.kind === 'group' && power.some((p) => p.on) ? this.activeBox(screen, ahead) : null);
    if (feed) for (const tv of screen.tvs) if (tv.aim!.power) tv.aim!.input = feed.input;
    if (box && contentId) box.aim = { contentId };
  }

  /** Never rejects: one failure here must not stop every later command to this screen. */
  private async step(plan: Plan) {
    const { screen } = plan;
    try {
      // Someone may have removed the screen while this waited its turn.
      if (this.screens.get(screen.id) === screen) {
        await this.execute(plan);
        this.save(screen);
      }
    } catch (err) {
      console.error(err);
    } finally {
      screen.pending--;
      if (!screen.pending) for (const device of [...screen.tvs, ...screen.boxes]) device.aim = null;
      this.changed();
    }
  }

  private async execute({ screen, power, box, contentId }: Plan) {
    const failed = new Set<object>();
    const silent: string[] = [];
    const problems: string[] = [];
    const called = (tv: Tv) => (screen.kind === 'single' ? screen.name : tv.name);
    // A shared TV that was off may have missed a source change, so match it to the rest of the group.
    const feed = box ?? (screen.kind === 'group' && power.some((p) => p.on) ? this.activeBox(screen) : null);
    const attempt = async (what: string, device: { online: boolean }, fn: () => Promise<void>) => {
      try {
        await fn();
        device.online = true;
      } catch (err) {
        failed.add(device);
        device.online = err instanceof DeviceProblem;
        if (err instanceof DeviceProblem) problems.push(`${what} ${err.message}`);
        else silent.push(what);
      }
    };
    await Promise.all(
      power.filter(({ tv }) => screen.tvs.includes(tv)).map(({ tv, on }) =>
        attempt(called(tv), tv, async () => {
          await tv.driver.setPower(on);
          await this.refreshTv(tv, { power: on });
        }),
      ),
    );
    if (feed) {
      const inputs = screen.tvs
        .filter((tv) => tv.power && !failed.has(tv))
        .map((tv) =>
          attempt(called(tv), tv, async () => {
            await tv.driver.setInput(feed.input);
            await this.refreshTv(tv, { input: feed.input });
          }),
        );
      const tune = box && contentId
        ? attempt(`${BOX_LABEL[box.kind]} box`, box, async () => {
            await box.driver.play(contentId);
            const seen = await box.driver.read();
            box.contentId = seen ? seen.contentId : contentId;
          })
        : null;
      await Promise.all([...inputs, tune]);
    }
    if (failed.size) {
      if (silent.length) problems.unshift(`No answer from ${[...new Set(silent)].join(' and ')}`);
      screen.error = problems.join('. ');
      screen.errorUntil = problems.length > (silent.length ? 1 : 0) ? Date.now() + PROBLEM_SHOWN : 0;
      writeLog(this.db, null, `${screen.name}: ${screen.error}`, false);
    }
  }

  /** Trusts what the TV reports. Falls back to the command only when it can't report. */
  private async refreshTv(tv: Tv, sent: { power?: boolean; input?: number }) {
    const seen = await tv.driver.read();
    if (seen) this.believe(tv, seen);
    else Object.assign(tv, sent, { sure: false });
  }

  private believe(tv: Tv, { power, input, sure = true }: TvReading) {
    Object.assign(tv, { power, input: input ?? tv.input, sure });
  }

  private save(screen: Screen) {
    const tv = this.db.prepare('UPDATE tvs SET power = ?, input = ? WHERE id = ?');
    const box = this.db.prepare('UPDATE boxes SET content_id = ? WHERE id = ?');
    for (const t of screen.tvs) tv.run(t.power ? 1 : 0, t.input, t.id);
    for (const b of screen.boxes) box.run(b.contentId, b.id);
  }

  /** Asks every device that can answer what it's doing, to catch use of the real remotes. */
  async poll() {
    let changed = false;
    await Promise.all(
      [...this.screens.values()].map(async (screen) => {
        if (screen.pending) return;
        const version = screen.version;
        const before = JSON.stringify(this.pollState(screen));
        const seen = await Promise.all(
          [...connected(screen), ...(this.channels ? screen.boxes : [])].map(async (device) => {
            try {
              return { device, online: true, state: await device.driver.read(), problem: null };
            } catch (err) {
              return { device, online: false, state: null, problem: err instanceof DeviceProblem ? err.message : null };
            }
          }),
        );
        // A command went out while we were asking, so these answers are already old.
        if (screen.version !== version || this.screens.get(screen.id) !== screen) return;
        const picture = JSON.stringify(this.picture(screen));
        for (const { device, online, state } of seen) {
          device.online = online;
          if (!state) continue;
          if ('power' in state) this.believe(device as Tv, state);
          else Object.assign(device, state);
        }
        const problem = seen.find((s) => s.problem);
        if (problem) screen.error = `${screen.kind === 'group' && 'name' in problem.device ? problem.device.name : screen.name} ${problem.problem}`;
        else if (screen.error && Date.now() >= screen.errorUntil && seen.every((s) => s.online)) screen.error = null;
        if (JSON.stringify(this.picture(screen)) !== picture) {
          // Someone used a real remote, so an older undo no longer fits.
          screen.version++;
          this.save(screen);
        }
        if (JSON.stringify(this.pollState(screen)) !== before) changed = true;
      }),
    );
    if (changed) this.changed();
  }

  private pollState(s: Screen) {
    return [s.error, this.picture(s), [...s.tvs, ...s.boxes].map((d) => d.online), s.tvs.map((t) => t.sure)];
  }

  private picture(s: Screen) {
    return [s.tvs.map((t) => [t.power, t.input]), s.boxes.map((b) => b.contentId)];
  }

  /** Hangs up on every real TV. */
  close() {
    for (const { driver } of this.real.values()) driver.close?.();
    this.real.clear();
  }

  /** Resolves when every command sent so far has finished. */
  async idle() {
    await Promise.all([...this.screens.values()].map((s) => s.queue));
  }
}
