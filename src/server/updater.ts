import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UPDATE_STEPS, type UpdateRun, type UpdateStep } from '../shared/console.ts';
import { UserError } from './errors.ts';
import { redact } from './server-log.ts';

/** The server's helper normally starts within a second or two. */
const PICKUP = 60_000;
/** Longer than the helper's own limits added together, so a run this old was cut off. */
const GIVE_UP = 45 * 60_000;
const KEEP = 20;
const LOG_LIMIT = 64 * 1024;

/**
 * Asks for an update. It can't install one, because the app has no rights on the server it runs on.
 *
 * It leaves a note in the data folder saying which version an admin chose. A small helper outside the app, set up by
 * deploy/install.sh, reads the note, checks that the version really is a newer one on GitHub's main, and installs it.
 *
 *   request      "<commit> <id>", removed by the helper when it starts
 *   <id>.json    who asked, and for what. Written here.
 *   <id>.state   "download", "build", "install", "installed" or "failed". Written by the helper.
 *   <id>.log     what happened. Written by the helper.
 *   helper       there only while the helper is set up. Written by the installer.
 */
export class Updater {
  private dir: string | null;

  constructor(dataDir?: string) {
    this.dir = dataDir ? join(dataDir, 'updates') : null;
  }

  get ready() {
    return this.dir !== null && existsSync(join(this.dir, 'helper'));
  }

  private read(file: string) {
    try {
      return readFileSync(join(this.dir!, file), 'utf8');
    } catch {
      return null;
    }
  }

  private ids() {
    if (!this.dir || !existsSync(this.dir)) return [];
    return readdirSync(this.dir).flatMap((f) => /^(\d{13})\.json$/.exec(f)?.[1] ?? []).sort().reverse();
  }

  /** Newest first. */
  runs(): UpdateRun[] {
    return this.ids().flatMap((id) => {
      try {
        const { by, from, to } = JSON.parse(this.read(`${id}.json`)!) as Record<string, unknown>;
        return [{ id, at: Number(id), by: String(by), from: String(from), to: String(to), ...this.progress(id) }];
      } catch {
        return [];
      }
    });
  }

  private progress(id: string): Pick<UpdateRun, 'state' | 'step' | 'endedAt' | 'log'> {
    const age = Date.now() - Number(id);
    const said = this.read(`${id}.state`)?.trim();
    const text = this.read(`${id}.log`);
    const log = text && redact(text.slice(-LOG_LIMIT));
    if (said === 'installed' || said === 'failed') {
      return { state: said, step: null, endedAt: statSync(join(this.dir!, `${id}.state`)).mtimeMs, log };
    }
    if (age > GIVE_UP) return { state: 'stopped', step: null, endedAt: null, log };
    const step = UPDATE_STEPS.includes(said as UpdateStep) ? (said as UpdateStep) : null;
    if (!step && age > PICKUP && this.withdraw(id)) return { state: 'failed', step: null, endedAt: Date.now(), log: this.read(`${id}.log`) };
    return { state: 'working', step, endedAt: null, log };
  }

  /** Takes the note back, unless the helper already has it. An update must never start long after someone asked. */
  private withdraw(id: string) {
    if (!this.read('request')?.includes(id)) return false;
    try {
      rmSync(join(this.dir!, 'request'));
    } catch {
      return false;
    }
    writeFileSync(join(this.dir!, `${id}.log`), "The server's update helper didn't start, so nothing was changed.\nSee why on the server: sudo systemctl status viewpoint-update.path viewpoint-update.service\n");
    writeFileSync(join(this.dir!, `${id}.state`), 'failed\n');
    return true;
  }

  /** Throws if an update can't start now. */
  check() {
    if (!this.ready) throw new UserError(409, 'no_helper', "This server isn't set up to update from here. Update it in a terminal.");
    if (this.runs()[0]?.state === 'working') throw new UserError(409, 'updating', 'An update is already being installed.');
  }

  start(by: string, from: string, to: string) {
    this.check();
    if (!this.dir) return;
    for (const old of this.ids().slice(KEEP - 1)) for (const x of ['json', 'state', 'log']) rmSync(join(this.dir, `${old}.${x}`), { force: true });
    const id = String(Date.now());
    writeFileSync(join(this.dir, `${id}.json`), JSON.stringify({ by, from, to }));
    // Renamed into place, so the helper never sees half a note.
    writeFileSync(join(this.dir, 'request.new'), `${to} ${id}\n`);
    renameSync(join(this.dir, 'request.new'), join(this.dir, 'request'));
  }
}
