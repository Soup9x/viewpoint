import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import type { LogLevel, Problem, ServerLogEntry } from '../shared/console.ts';

const KEEP = 5000;
const FILE_LIMIT = 2 * 1024 * 1024;
const REPEAT = 60_000;
const STOPPED = 'Viewpoint stopped';

/** Takes out anything that could let someone in. The log is for finding problems, never for reading secrets. */
export function redact(text: string): string {
  return text
    .replace(/-----BEGIN [^-]+-----[\s\S]*?(-----END [^-]+-----|$)/g, '[hidden]')
    .replace(/otpauth:\/\/\S+/gi, '[hidden]')
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]+/gi, '$1 [hidden]')
    .replace(/\/\/[^\s/@]+@/g, '//[hidden]@')
    .replace(/([?&][\w.-]+=)[^&\s"']+/g, '$1[hidden]')
    .replace(
      /((?:["']?)[\w-]*(?:password|passwd|secret|token|cookie|authorization|api[_-]?key|private[_-]?key|\bpin|setup code|recovery code)[\w-]*["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi,
      '$1[hidden]',
    )
    // Session tokens, hashes and keys are long runs with digits in them. File paths have slashes and dots.
    .replace(/(?<![\w-])(?=[\w-]*\d)[\w-]{32,}={0,2}/g, '[hidden]');
}

/** One entry as plain text, for the download and for Docker's log. */
export const asText = (e: ServerLogEntry) =>
  `${new Date(e.at).toISOString()} ${e.level.toUpperCase().padEnd(7)} ${e.message}${e.detail ? `\n    ${e.detail.replaceAll('\n', '\n    ')}` : ''}`;

/** What the server did and what went wrong, for the console. Keeps two files at most, so it can't fill the disk. */
export class ServerLog {
  private file: string | null = null;
  private entries: ServerLogEntry[] = [];
  private nextId = 1;
  /** Seen again within a minute, so a problem that repeats every few seconds doesn't bury the rest. */
  private recent = new Map<string, number>();
  /** Set once the log also goes to the terminal, which is where Docker's log comes from. */
  private print = false;

  constructor(dir?: string) {
    if (!dir) return;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = join(dir, 'server.log');
      for (const f of [`${file}.1`, file]) if (existsSync(f)) this.load(readFileSync(f, 'utf8'));
      this.entries = this.entries.slice(-KEEP);
      this.nextId = (this.entries.at(-1)?.id ?? 0) + 1;
      this.file = file;
    } catch (err) {
      // A log that can't be saved must never keep the TVs from working.
      this.add('warning', "The log can't be saved, so it starts empty after a restart", err);
    }
  }

  private load(text: string) {
    for (const line of text.split('\n')) {
      try {
        const e = JSON.parse(line) as ServerLogEntry;
        if (typeof e.id === 'number' && typeof e.message === 'string') this.entries.push(e);
      } catch {
        // The last line can be cut short by a power cut.
      }
    }
  }

  add(level: LogLevel, message: string, cause?: unknown) {
    const now = Date.now();
    const entry: ServerLogEntry = { id: this.nextId, at: now, level, message: redact(message).slice(0, 500) };
    if (cause !== undefined) entry.detail = redact(typeof cause === 'string' ? cause : inspect(cause, { depth: 2 })).slice(0, 4000);
    const key = `${level} ${entry.message}`;
    if (level !== 'info' && now - (this.recent.get(key) ?? 0) < REPEAT) return;
    for (const [old, at] of this.recent) if (now - at >= REPEAT) this.recent.delete(old);
    this.recent.set(key, now);
    this.nextId++;
    this.entries.push(entry);
    if (this.entries.length > KEEP) this.entries.shift();
    if (this.print) (level === 'info' ? process.stdout : process.stderr).write(`${asText(entry)}\n`);
    if (!this.file) return;
    try {
      if (existsSync(this.file) && statSync(this.file).size > FILE_LIMIT) renameSync(this.file, `${this.file}.1`);
      appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch {
      // Disk full or read-only. The entry is still in memory, and the console warns about the disk.
    }
  }

  started(version: string) {
    const last = this.entries.at(-1);
    if (last && last.message !== STOPPED) this.add('warning', "Viewpoint didn't shut down normally last time. The server may have lost power or crashed");
    this.add('info', `Viewpoint started, version ${version}`);
  }

  stopped() {
    this.add('info', STOPPED);
  }

  /** Newest first. */
  list({ levels, search = '', before = Infinity, limit = 200 }: { levels?: readonly LogLevel[]; search?: string; before?: number; limit?: number } = {}) {
    const words = search.trim().toLowerCase();
    const out: ServerLogEntry[] = [];
    for (let i = this.entries.length - 1; i >= 0 && out.length < limit; i--) {
      const e = this.entries[i]!;
      if (e.id >= before || (levels && !levels.includes(e.level))) continue;
      if (words && !`${e.message}\n${e.detail ?? ''}`.toLowerCase().includes(words)) continue;
      out.push(e);
    }
    return out;
  }

  problems(since: number): Problem[] {
    const found = new Map<string, Problem>();
    for (const e of this.entries) {
      if (e.level === 'info' || e.at < since) continue;
      const key = `${e.level} ${e.message}`;
      const p = found.get(key);
      if (p) Object.assign(p, { count: p.count + 1, lastAt: e.at, ...(e.detail && { detail: e.detail }) });
      else found.set(key, { level: e.level, message: e.message, count: 1, firstAt: e.at, lastAt: e.at, ...(e.detail && { detail: e.detail }) });
    }
    return [...found.values()].sort((a, b) => b.lastAt - a.lastAt);
  }

  /**
   * Also records whatever the rest of the server prints as an error, and crashes. From here on, every entry goes to
   * the terminal too, so Docker's log and the console tell the same story, with the same things taken out.
   */
  capture() {
    this.print = true;
    for (const [method, level] of [['error', 'error'], ['warn', 'warning']] as const) {
      console[method] = (...args: unknown[]) => {
        const err = args.find((a) => a instanceof Error);
        const text = args.filter((a) => typeof a === 'string').join(' ');
        this.add(level, [text, err?.message].filter(Boolean).join(': ') || inspect(args[0]), err);
      };
    }
    // Only watches. Node still stops the app, and Docker starts it again.
    process.on('uncaughtExceptionMonitor', (err) => this.add('error', `Viewpoint crashed: ${err instanceof Error ? err.message : String(err)}`, err));
  }
}
