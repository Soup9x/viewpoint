import { UserError } from './errors.ts';

const MINUTE = 60_000;
const FORGET = 60 * MINUTE;

export const tooMany = (ms: number) =>
  new UserError(429, 'locked', `Too many tries. Wait ${Math.ceil(ms / MINUTE)} min and try again.`);

/** Slows down guessing. After `free` tries, each further one waits longer, up to 15 minutes. Kept in memory. */
export class Limiter {
  private free: number;
  private tries = new Map<string, { count: number; until: number; at: number }>();

  constructor(free: number) {
    this.free = free;
  }

  /** Counts one try, before the answer is known, so parallel guesses can't slip past. True when it starts a wait. */
  count(key: string): boolean {
    const now = Date.now();
    let entry = this.tries.get(key);
    if (entry && entry.until > now) throw tooMany(entry.until - now);
    if (!entry || now - entry.at > FORGET) entry = { count: 0, until: 0, at: now };
    entry.count++;
    entry.at = now;
    if (entry.count >= this.free) entry.until = now + Math.min(15, 2 ** (entry.count - this.free)) * MINUTE;
    // Newest last, so the oldest go first when there are too many to remember.
    this.tries.delete(key);
    this.tries.set(key, entry);
    if (this.tries.size > 20_000) this.tries.delete(this.tries.keys().next().value!);
    return entry.until > now;
  }

  clear(key: string) {
    this.tries.delete(key);
  }
}
