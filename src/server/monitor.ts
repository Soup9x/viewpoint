import { existsSync, readdirSync, readFileSync, statfsSync, statSync } from 'node:fs';
import { cpus, freemem, totalmem, type as osType, release } from 'node:os';
import { join } from 'node:path';
import type { Notice, Overview, UpdateCheck, Updates, UsageSample } from '../shared/console.ts';
import { ALL_PERMISSIONS } from '../shared/types.ts';
import type { Actor } from './auth.ts';
import type { Engine } from './engine.ts';
import { UserError } from './errors.ts';
import type { ServerLog } from './server-log.ts';
import { Updater } from './updater.ts';

const EVERY = 30_000;
const DAY = 24 * 3600_000;
const REPO = 'Soup9x/viewpoint';

/** Reads every TV's state. It's never signed in, so it can't send anything. */
const WATCHER: Actor = {
  id: '', name: 'Viewpoint', roleId: 'admin', roleName: 'Admin', rank: 100, permissions: [...ALL_PERMISSIONS], via: 'password',
  verified: true, signedInAt: 0, mustChangePassword: false, twoStep: false, mustSetUpTwoStep: false, hasPin: false, areaIds: null, sessionHash: '',
};

interface Build { version: string; commit: string | null; builtAt: number | null }

/** The installer writes build.json. A copy run straight from the code only knows its version number. */
function readBuild(root: string): Build {
  const read = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8')) as Record<string, unknown>;
  try {
    const { version } = read('package.json');
    if (!existsSync(join(root, 'build.json'))) return { version: String(version), commit: null, builtAt: null };
    const b = read('build.json');
    const commit = typeof b.commit === 'string' && /^[0-9a-f]{40}$/.test(b.commit) ? b.commit : null;
    return { version: String(b.version ?? version), commit, builtAt: Date.parse(String(b.builtAt)) || null };
  } catch {
    return { version: 'unknown', commit: null, builtAt: null };
  }
}

export interface MonitorOptions {
  engine: Engine;
  log: ServerLog;
  /** The folder with the database and backups. Left out in the demo. */
  dataDir?: string;
  dbFile?: string;
  root?: string;
  fetch?: typeof fetch;
}

/** Measures the server and watches for trouble. It only reads, and only looks at what the engine already knows. */
export class Monitor {
  readonly startedAt = Date.now();
  readonly build: Build;
  /** What GitHub said last. Only this can be installed, so nobody installs something they weren't shown. */
  found: UpdateCheck | null = null;
  readonly updater: Updater;
  private options: MonitorOptions;
  private history: UsageSample[] = [];
  private lastCpu = this.cpuTimes();
  private silent = new Map<string, string>();
  private timer: NodeJS.Timeout;

  constructor(options: MonitorOptions) {
    this.options = options;
    this.updater = new Updater(options.dataDir);
    this.build = readBuild(options.root ?? join(import.meta.dirname, '..', '..'));
    this.timer = setInterval(() => this.tick(), EVERY);
    this.timer.unref();
  }

  close() {
    clearInterval(this.timer);
  }

  private cpuTimes() {
    let busy = 0;
    let all = 0;
    for (const { times } of cpus()) {
      const total = Object.values(times).reduce((a, b) => a + b, 0);
      all += total;
      busy += total - times.idle;
    }
    return { busy, all };
  }

  tick() {
    const cpu = this.cpuTimes();
    const spent = cpu.all - this.lastCpu.all;
    this.history.push({
      at: Date.now(),
      cpu: spent > 0 ? Math.min(100, Math.max(0, ((cpu.busy - this.lastCpu.busy) / spent) * 100)) : 0,
      memory: (1 - freemem() / totalmem()) * 100,
      app: process.memoryUsage.rss(),
    });
    this.lastCpu = cpu;
    while (this.history[0]!.at < Date.now() - DAY) this.history.shift();
    this.watchTvs();
  }

  private tvs() {
    const snapshot = this.options.engine.snapshot(WATCHER);
    const every = snapshot.screens.flatMap((s) =>
      s.tvs.map((t) => ({ ...t, label: s.kind === 'group' ? `${s.name}, ${t.name}` : s.name })),
    );
    const all = every.filter((t) => t.connected);
    // Infrared is one-way, so "answering" would be a guess.
    const twoWay = all.filter((t) => t.control !== 'ir');
    return { twoWay, silent: twoWay.filter((t) => !t.online), lastSent: all.length - twoWay.length, notConnected: every.length - all.length };
  }

  private watchTvs() {
    const { silent, twoWay } = this.tvs();
    const now = new Map(silent.map((t) => [t.id, t.label]));
    for (const [id, label] of now) if (!this.silent.has(id)) this.options.log.add('warning', `${label} stopped answering`);
    for (const [id, label] of this.silent) {
      if (!now.has(id) && twoWay.some((t) => t.id === id)) this.options.log.add('info', `${label} is answering again`);
    }
    this.silent = now;
  }

  private disk() {
    if (!this.options.dataDir) return null;
    try {
      const s = statfsSync(this.options.dataDir);
      return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
    } catch {
      return null;
    }
  }

  private databaseSize() {
    const { dbFile } = this.options;
    if (!dbFile) return 0;
    return ['', '-wal'].reduce((sum, x) => sum + (statSync(dbFile + x, { throwIfNoEntry: false })?.size ?? 0), 0);
  }

  overview(hours: number, openScreens: number): Overview {
    if (!this.history.length) this.tick();
    const now = Date.now();
    const tvs = this.tvs();
    const disk = this.disk();
    const usage = this.history.at(-1)!;
    const errorsToday = this.options.log.problems(now - DAY).filter((p) => p.level === 'error').length;
    const notices: Notice[] = [];
    if (disk && disk.free / disk.total < 0.1) {
      notices.push({ level: disk.free / disk.total < 0.03 ? 'error' : 'warning', text: 'The server is running out of disk space', help: 'Free up space on the server. When it is full, Viewpoint can’t save changes.' });
    }
    const lately = this.history.slice(-10);
    if (lately.length === 10 && lately.every((s) => s.memory > 92)) {
      notices.push({ level: 'warning', text: 'The server is short on memory', help: 'Something on the server has used most of its memory for at least 5 minutes.' });
    }
    if (lately.length === 10 && lately.every((s) => s.cpu > 90)) {
      notices.push({ level: 'warning', text: 'The server is very busy', help: 'Its processor has been over 90% for at least 5 minutes, so TVs may respond slowly.' });
    }
    if (tvs.silent.length) {
      const names = tvs.silent.map((t) => t.label);
      notices.push({
        level: 'warning',
        text: names.length === 1 ? `${names[0]} is not answering` : `${names.length} TVs are not answering`,
        help: `${names.length > 1 ? `${names.slice(0, 6).join('; ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}. ` : ''}Check the power and the network connection.`,
      });
    }
    if (errorsToday) {
      notices.push({ level: 'error', text: errorsToday === 1 ? '1 kind of error in the last 24 hours' : `${errorsToday} kinds of errors in the last 24 hours`, help: 'See Errors for what happened.' });
    }
    const span = this.history.filter((s) => s.at >= now - hours * 3600_000);
    // At most about 240 points, always ending on the newest.
    const step = Math.ceil(span.length / 240);
    return {
      now,
      startedAt: this.startedAt,
      demo: this.options.engine.sim !== null,
      version: this.build.version,
      node: process.version,
      system: `${osType()} ${release()}`,
      cores: cpus().length,
      usage,
      history: span.filter((_, i) => (span.length - 1 - i) % step === 0),
      memoryTotal: totalmem(),
      disk,
      databaseSize: this.databaseSize(),
      openScreens,
      tvs: { answering: tvs.twoWay.length - tvs.silent.length, silent: tvs.silent.map((t) => t.label), lastSent: tvs.lastSent, notConnected: tvs.notConnected },
      notices,
      errorsToday,
    };
  }

  updates(): Updates {
    const { dataDir } = this.options;
    const backups = !dataDir ? [] : readdirSync(dataDir)
      .filter((f) => /^backup-.*\.db$/.test(f))
      .flatMap((name) => {
        const s = statSync(join(dataDir, name), { throwIfNoEntry: false });
        return s ? [{ name, at: s.mtimeMs, size: s.size }] : [];
      })
      .sort((a, b) => b.at - a.at);
    return {
      ...this.build,
      startedAt: this.startedAt,
      repo: REPO,
      canInstall: this.build.commit !== null && this.updater.ready,
      found: this.found,
      runs: this.updater.runs(),
      backups,
    };
  }

  /** Asks GitHub what's new. Runs only when an admin presses the button, and sends nothing but this copy's commit. */
  async checkForUpdates(): Promise<UpdateCheck> {
    const { commit } = this.build;
    if (!commit) throw new UserError(409, 'no_build', "This copy wasn't made by the installer, so there's nothing to compare.");
    const ask = async (path: string, accept = 'application/vnd.github+json') => {
      try {
        return await (this.options.fetch ?? fetch)(`https://api.github.com/repos/${REPO}/${path}`, {
          headers: { accept, 'user-agent': 'viewpoint' },
          signal: AbortSignal.timeout(10_000),
        });
      } catch (err) {
        this.options.log.add('warning', "Couldn't reach GitHub to check for updates", err);
        throw new UserError(502, 'offline', "Couldn't reach GitHub. Check that the server has internet access.");
      }
    };
    // Main can move at any moment. Naming the commit keeps the list of changes and what gets installed the same.
    const main = await ask('commits/main', 'application/vnd.github.sha');
    const newest = main.ok ? (await main.text()).trim() : '';
    if (!/^[0-9a-f]{40}$/.test(newest)) throw new UserError(502, 'refused', `GitHub didn't answer the question (${main.status}). Try again later.`);
    const res = await ask(`compare/${commit}...${newest}`);
    if (res.status === 404) throw new UserError(502, 'unknown', "GitHub doesn't have this version, so it can't be compared.");
    if (!res.ok) throw new UserError(502, 'refused', `GitHub didn't answer the question (${res.status}). Try again later.`);
    const body = (await res.json().catch(() => null)) as { status?: unknown; ahead_by?: unknown; commits?: { commit?: { message?: unknown; committer?: { date?: unknown } } }[] } | null;
    if (typeof body?.ahead_by !== 'number' || !Array.isArray(body.commits)) throw new UserError(502, 'refused', "GitHub's answer didn't make sense. Try again later.");
    const changes = body.commits
      .map((c) => ({ title: String(c.commit?.message ?? '').split('\n')[0]!.slice(0, 120), at: Date.parse(String(c.commit?.committer?.date)) || 0 }))
      .filter((c) => c.title && !c.title.startsWith('Merge '));
    // Merges only join work together, so they aren't counted. GitHub leaves some out of a very long list.
    const complete = body.commits.length === body.ahead_by && changes.length > 0;
    this.found = {
      at: Date.now(),
      commit: newest,
      apart: body.status === 'diverged',
      behind: complete ? changes.length : body.ahead_by,
      changes: changes.slice(-20).reverse(),
    };
    return this.found;
  }
}
