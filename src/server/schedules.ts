import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ALL_PERMISSIONS, DAY_START, type Permission, type SchedulePage, type ScheduleInput, type ScheduleView, type SpecialDay } from '../shared/types.ts';
import type { Actor } from './auth.ts';
import { getSetting, newId, setSetting, tx, writeLog, type Db } from './db.ts';
import type { Engine } from './engine.ts';
import { UserError } from './errors.ts';
import type { Presets } from './presets.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** After a restart, a schedule this late still runs. Later than that, it could surprise a full room. */
const GRACE = 15 * MINUTE;
/** How far ahead to look for the next run. */
const LOOK_AHEAD = 60;

// ---- Dates and time zones ----

const formats = new Map<string, Intl.DateTimeFormat>();

/** What the clock on the wall shows, written as if it were UTC. */
function wall(at: number, zone: string): number {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formats.set(zone, format);
  }
  const p = Object.fromEntries(format.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute, p.second);
}

const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const weekday = (date: string) => new Date(date).getUTCDay();

/**
 * The moment a clock shows this time. When clocks go back and it happens twice, the first one.
 * When clocks go forward past it, the same distance after the jump.
 */
export function momentOf(date: string, time: string, zone: string): number {
  const want = Date.parse(`${date}T${time}:00Z`);
  const [early, late] = [want - DAY, want + DAY].map((near) => want - (wall(near, zone) - near)) as [number, number];
  return wall(early, zone) !== want && wall(late, zone) === want ? late : early;
}

/** The bar's day, which runs until DAY_START the next morning. */
export function barDay(at: number, zone: string): string {
  const [hours, minutes] = DAY_START.split(':').map(Number) as [number, number];
  return new Date(wall(at, zone) - (hours * 60 + minutes) * MINUTE).toISOString().slice(0, 10);
}

const validZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

// ---- The scheduler ----

interface Schedule extends ScheduleInput {
  id: string;
  /** Everything due up to this moment has been dealt with. */
  handled: number;
}
interface Run {
  at: number;
  date: string;
  changed: boolean;
}

export class Schedules {
  private db: Db;
  private engine: Engine;
  private presets: Presets;

  constructor(db: Db, engine: Engine, presets: Presets) {
    this.db = db;
    this.engine = engine;
    this.presets = presets;
  }

  /** Schedules act on the whole building, so someone limited to certain rooms can't set them. */
  mayEdit(actor: Actor) {
    return actor.permissions.includes('schedules.edit') && actor.areaIds === null;
  }

  get zone(): string {
    return getSetting(this.db, 'timeZone') ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  all(): Schedule[] {
    const rows = this.db.prepare('SELECT * FROM schedules ORDER BY time, name').all() as {
      id: string; name: string; preset_id: string | null; days: string; time: string; active: number; handled: number;
    }[];
    return rows
      .map((r) => ({
        id: r.id, name: r.name, presetId: r.preset_id, days: JSON.parse(r.days) as number[], time: r.time, active: r.active === 1, handled: r.handled,
      }))
      // In the order of the bar's day, so a 1 AM closing comes last.
      .sort((a, b) => Number(a.time < DAY_START) - Number(b.time < DAY_START));
  }

  specialDays(): SpecialDay[] {
    const rows = this.db.prepare('SELECT * FROM special_days ORDER BY date').all() as { date: string; name: string; closed: number; changes: string }[];
    return rows.map((r) => ({ date: r.date, name: r.name, closed: r.closed === 1, changes: JSON.parse(r.changes) as SpecialDay['changes'] }));
  }

  /** Names of the schedules that use a preset. */
  using(presetId: string): string[] {
    return this.all().filter((s) => s.presetId === presetId).map((s) => s.name);
  }

  /** When a schedule runs on one of the bar's days, or null if it doesn't. */
  private runOn(s: Schedule, date: string, special: SpecialDay | undefined, zone: string): Run | null {
    const change = special?.changes[s.id];
    const time = change !== undefined ? change : !special?.closed && s.days.includes(weekday(date)) ? s.time : null;
    if (time === null) return null;
    return { at: momentOf(time < DAY_START ? addDays(date, 1) : date, time, zone), date, changed: change !== undefined };
  }

  private next(s: Schedule, now: number, specials: Map<string, SpecialDay>, zone: string): Run | null {
    if (!s.active) return null;
    const today = barDay(now, zone);
    for (let i = 0; i < LOOK_AHEAD; i++) {
      const date = addDays(today, i);
      const run = this.runOn(s, date, specials.get(date), zone);
      if (run && run.at > now) return run;
    }
    return null;
  }

  page(now = Date.now()): SchedulePage {
    const { zone } = this;
    const today = barDay(now, zone);
    const specialDays = this.specialDays().filter((d) => d.date >= today);
    const byDate = new Map(specialDays.map((d) => [d.date, d]));
    return {
      timeZone: zone,
      timeZoneSet: getSetting(this.db, 'timeZone') !== null,
      today,
      schedules: this.all().map(({ handled: _handled, ...s }): ScheduleView => ({ ...s, next: this.next({ ...s, handled: 0 }, now, byDate, zone) })),
      specialDays,
    };
  }

  /** Runs whatever has come due since the last time. */
  tick(now = Date.now()) {
    const schedules = this.all().filter((s) => s.active);
    if (!schedules.length) return;
    const { zone } = this;
    const specials = new Map(this.specialDays().map((d) => [d.date, d]));
    const today = barDay(now, zone);
    const due: { schedule: Schedule; at: number }[] = [];
    for (const schedule of schedules) {
      const runs = [-2, -1, 0]
        .map((i) => addDays(today, i))
        .map((date) => this.runOn(schedule, date, specials.get(date), zone))
        .filter((r) => r !== null && r.at > schedule.handled && r.at <= now) as Run[];
      if (runs.length) due.push({ schedule, at: Math.max(...runs.map((r) => r.at)) });
    }
    due.sort((a, b) => a.at - b.at);
    for (const { schedule, at } of due) {
      // Noted first, so a crash halfway can't make it run again later.
      this.db.prepare('UPDATE schedules SET handled = ? WHERE id = ?').run(now, schedule.id);
      if (now - at > GRACE) {
        const when = new Date(at).toLocaleString('en-US', { timeZone: zone, weekday: 'long', hour: 'numeric', minute: '2-digit' });
        writeLog(this.db, null, `Schedule ${schedule.name} didn't run on ${when}, because Viewpoint wasn't running`, false);
        console.warn(`Schedule ${schedule.name} didn't run on ${when}, because Viewpoint wasn't running`);
      } else {
        this.run(schedule);
      }
    }
    if (due.length) this.engine.changed();
  }

  private run(s: Schedule) {
    const actor: Actor = {
      id: 'schedule', name: `Schedule ${s.name}`, roleId: 'admin', roleName: 'Schedule', rank: 0, permissions: [...ALL_PERMISSIONS], areaIds: null,
      via: 'password', mustChangePassword: false, hasPin: false, twoStep: false, mustSetUpTwoStep: false, sessionHash: '', verified: false, signedInAt: 0,
    };
    try {
      // Whoever set it up already agreed to the sound changing, and nobody is here to ask.
      const { applied } = s.presetId
        ? this.presets.use(actor, s.presetId, true, true)
        : this.presets.set(actor, { items: this.engine.allOff(), sound: [] }, 'Turned every TV off', true, true);
      if (!applied) writeLog(this.db, actor, 'Ran, and everything was already set');
    } catch (err) {
      writeLog(this.db, actor, err instanceof UserError ? err.message : "Didn't run, because something went wrong in Viewpoint", false);
      if (err instanceof UserError) console.warn(`${actor.name} didn't run: ${err.message}`);
      else console.error(err);
    }
  }

  /** Makes an edit. Anything already due runs first, and an edit never makes something run for a time that has passed. */
  edit(change: () => void) {
    this.tick();
    tx(this.db, () => {
      change();
      this.db.prepare('UPDATE schedules SET handled = ?').run(Date.now());
      this.db.prepare('DELETE FROM special_days WHERE date < ?').run(addDays(barDay(Date.now(), this.zone), -2));
    });
    this.engine.changed();
  }

  saveSpecialDay({ date, name, closed, changes }: SpecialDay) {
    const known = new Set(this.all().map((s) => s.id));
    const kept = Object.fromEntries(Object.entries(changes).filter(([id]) => known.has(id)));
    this.db
      .prepare('INSERT INTO special_days VALUES (?, ?, ?, ?) ON CONFLICT(date) DO UPDATE SET name = excluded.name, closed = excluded.closed, changes = excluded.changes')
      .run(date, name, closed ? 1 : 0, JSON.stringify(kept));
  }

  /** The moment a one-time change would run. */
  momentFor(date: string, time: string): number {
    return momentOf(time < DAY_START ? addDays(date, 1) : date, time, this.zone);
  }
}

// ---- Routes ----

interface Options {
  db: Db;
  engine: Engine;
  schedules: Schedules;
  ready: (req: FastifyRequest, permission?: Permission) => Actor;
  parse: <T extends z.ZodType>(schema: T, body: unknown) => z.infer<T>;
}

const name = z.string().trim().max(40, 'Keep the name under 40 characters.');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a time.');
const date = z.iso.date('Pick a date.');
const zoneSchema = z.string().max(64).refine(validZone, 'Pick a time zone from the list.');
const scheduleSchema = z.object({
  name: name.min(1, 'Enter a name.'),
  presetId: z.string().max(64).nullable(),
  days: z.array(z.number().int().min(0).max(6)).min(1, 'Pick at least one day.').max(7).transform((d) => [...new Set(d)].sort()),
  time,
  active: z.boolean(),
});
const daySchema = z.object({ name, closed: z.boolean(), changes: z.record(z.string().max(64), time.nullable()) });

export function scheduleRoutes(app: FastifyInstance, { db, engine, schedules, ready, parse }: Options) {
  const editor = (req: FastifyRequest) => {
    const actor = ready(req, 'schedules.edit');
    if (!schedules.mayEdit(actor)) throw new UserError(403, 'forbidden', 'Schedules cover the whole building, and your account is limited to certain rooms.');
    return actor;
  };
  const find = (id: string) => {
    const found = schedules.all().find((s) => s.id === id);
    if (!found) throw new UserError(404, 'not_found', 'That schedule no longer exists.');
    return found;
  };
  const checkPreset = (presetId: string | null) => {
    if (presetId && !engine.presets().some((p) => p.id === presetId)) throw new UserError(400, 'invalid', 'That preset no longer exists.');
  };
  const checkDate = (given: string) => {
    const day = parse(date, given);
    if (day < schedules.page().today) throw new UserError(400, 'invalid', 'That day has already passed.');
    return day;
  };
  const nice = (day: string) => new Date(day).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric' });

  app.get('/api/schedules', async (req) => {
    editor(req);
    return schedules.page();
  });

  app.post('/api/schedules', async (req) => {
    const actor = editor(req);
    const body = parse(scheduleSchema.extend({ timeZone: zoneSchema.optional() }), req.body);
    checkPreset(body.presetId);
    const id = newId('sc');
    schedules.edit(() => {
      // The server's own clock is often set to UTC, so the first schedule brings the time zone of whoever made it.
      if (body.timeZone && getSetting(db, 'timeZone') === null) setSetting(db, 'timeZone', body.timeZone);
      db.prepare('INSERT INTO schedules (id, name, preset_id, days, time, active, handled) VALUES (?, ?, ?, ?, ?, ?, 0)').run(
        id, body.name, body.presetId, JSON.stringify(body.days), body.time, body.active ? 1 : 0,
      );
    });
    writeLog(db, actor, `Created schedule ${body.name}`);
    return { id };
  });

  app.put<{ Params: { id: string } }>('/api/schedules/:id', async (req) => {
    const actor = editor(req);
    const body = parse(scheduleSchema, req.body);
    find(req.params.id);
    checkPreset(body.presetId);
    schedules.edit(() => {
      db.prepare('UPDATE schedules SET name = ?, preset_id = ?, days = ?, time = ?, active = ? WHERE id = ?').run(
        body.name, body.presetId, JSON.stringify(body.days), body.time, body.active ? 1 : 0, req.params.id,
      );
    });
    writeLog(db, actor, `Edited schedule ${body.name}`);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/schedules/:id', async (req) => {
    const actor = editor(req);
    const found = find(req.params.id);
    schedules.edit(() => db.prepare('DELETE FROM schedules WHERE id = ?').run(found.id));
    writeLog(db, actor, `Deleted schedule ${found.name}`);
    return { ok: true };
  });

  /** Changes or skips one run, and leaves every other day alone. */
  app.post<{ Params: { id: string } }>('/api/schedules/:id/once', async (req) => {
    const actor = editor(req);
    const body = parse(z.object({ date, time: time.nullable() }), req.body);
    const found = find(req.params.id);
    const day = checkDate(body.date);
    if (body.time && schedules.momentFor(day, body.time) <= Date.now()) throw new UserError(400, 'invalid', 'That time has already passed.');
    schedules.edit(() => {
      const special = schedules.specialDays().find((d) => d.date === day) ?? { date: day, name: '', closed: false, changes: {} };
      schedules.saveSpecialDay({ ...special, changes: { ...special.changes, [found.id]: body.time } });
    });
    writeLog(db, actor, `${body.time ? 'Moved' : 'Skipped'} schedule ${found.name} on ${nice(day)}`);
    return { ok: true };
  });

  app.put<{ Params: { date: string } }>('/api/special-days/:date', async (req) => {
    const actor = editor(req);
    const body = parse(daySchema, req.body);
    const day = checkDate(req.params.date);
    schedules.edit(() => schedules.saveSpecialDay({ date: day, ...body }));
    writeLog(db, actor, `Set special hours for ${nice(day)}`);
    return { ok: true };
  });

  app.delete<{ Params: { date: string } }>('/api/special-days/:date', async (req) => {
    const actor = editor(req);
    const day = parse(date, req.params.date);
    schedules.edit(() => db.prepare('DELETE FROM special_days WHERE date = ?').run(day));
    writeLog(db, actor, `Removed special hours for ${nice(day)}`);
    return { ok: true };
  });

  app.put('/api/schedule-time-zone', async (req) => {
    const actor = editor(req);
    const { timeZone } = parse(z.object({ timeZone: zoneSchema }), req.body);
    schedules.edit(() => setSetting(db, 'timeZone', timeZone));
    writeLog(db, actor, `Set the time zone for schedules to ${timeZone}`);
    return { ok: true };
  });
}
