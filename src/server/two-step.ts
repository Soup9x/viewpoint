import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { getSetting, setSetting, tx, writeLog, type Db } from './db.ts';
import { UserError } from './errors.ts';
import { tooMany } from './limiter.ts';
import type { Vault } from './vault.ts';

const MINUTE = 60_000;
const STEP = 30_000;
const SETUP_TIME = 15 * MINUTE;
const RECOVERY_CODES = 10;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(bytes: Buffer): string {
  let out = '';
  let held = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    held += 8;
    while (held >= 5) {
      held -= 5;
      out += ALPHABET[(value >>> held) & 31];
    }
    value &= (1 << held) - 1;
  }
  return held ? out + ALPHABET[(value << (5 - held)) & 31] : out;
}

/** The six digits an authenticator app shows during one 30-second step (RFC 6238). */
export function codeAt(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const at = mac[19]! & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** The step a code belongs to, allowing one step either way for clocks that disagree. Never one already used. */
function matchStep(secret: Buffer, code: string, after: number): number | null {
  const now = Math.floor(Date.now() / STEP);
  let found: number | null = null;
  for (const step of [now - 1, now, now + 1]) {
    const same = timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(code));
    if (same && step > after && found === null) found = step;
  }
  return found;
}

const tidy = (code: string) => code.replace(/[\s-]/g, '').toUpperCase();
const hashCode = (code: string) => createHash('sha256').update(code).digest('hex');
const wrong = () => new UserError(401, 'bad_code', "That code didn't work. Wait for a new one and try again.");

interface Row {
  secret: string;
  last_step: number;
  fails: number;
  locked_until: number;
}

export class TwoStep {
  private db: Db;
  private vault: Vault;
  /** Secrets shown to someone who hasn't proved their app works yet. */
  private pending = new Map<string, { secret: Buffer; until: number }>();

  constructor(db: Db, vault: Vault) {
    this.db = db;
    this.vault = vault;
  }

  private row(userId: string) {
    return this.db.prepare('SELECT * FROM two_step WHERE user_id = ?').get(userId) as unknown as Row | undefined;
  }

  isOn = (userId: string) => this.row(userId) !== undefined;

  codesLeft(userId: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?').get(userId) as { n: number }).n;
  }

  // ---- Who must use it ----

  requiredFor(): 'all' | string[] {
    return JSON.parse(getSetting(this.db, 'twoStepFor') ?? '[]') as 'all' | string[];
  }
  setRequiredFor(who: 'all' | string[]) {
    setSetting(this.db, 'twoStepFor', JSON.stringify(who));
  }
  isRequired(roleId: string): boolean {
    const who = this.requiredFor();
    return who === 'all' || who.includes(roleId);
  }

  // ---- Turning it on and off ----

  start(userId: string): string {
    if (this.isOn(userId)) throw new UserError(409, 'done', 'Two-step sign-in is already on.');
    const secret = randomBytes(20);
    this.pending.set(userId, { secret, until: Date.now() + SETUP_TIME });
    return base32(secret);
  }

  /** Turns it on once a code proves the app is set up. Returns the recovery codes, which are never shown again. */
  confirm(userId: string, code: string): string[] {
    const pending = this.pending.get(userId);
    if (!pending || pending.until < Date.now()) {
      this.pending.delete(userId);
      throw new UserError(409, 'expired', 'This took too long. Start again.');
    }
    const digits = tidy(code);
    const step = /^\d{6}$/.test(digits) ? matchStep(pending.secret, digits, 0) : null;
    if (step === null) throw wrong();
    this.pending.delete(userId);
    return tx(this.db, () => {
      this.db.prepare('INSERT INTO two_step (user_id, secret, last_step) VALUES (?, ?, ?)').run(userId, this.vault.seal(pending.secret, userId), step);
      return this.writeCodes(userId);
    });
  }

  newCodes = (userId: string): string[] => tx(this.db, () => this.writeCodes(userId));

  private writeCodes(userId: string): string[] {
    this.db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId);
    const add = this.db.prepare('INSERT INTO recovery_codes VALUES (?, ?)');
    return Array.from({ length: RECOVERY_CODES }, () => {
      const code = base32(randomBytes(10));
      add.run(userId, hashCode(code));
      return code.match(/.{4}/g)!.join('-');
    });
  }

  remove(userId: string) {
    tx(this.db, () => {
      this.db.prepare('DELETE FROM two_step WHERE user_id = ?').run(userId);
      this.db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId);
    });
  }

  // ---- Checking a code ----

  /** Passes for a fresh app code or an unused recovery code. Each works once. */
  check(user: { id: string; name: string }, code: string) {
    const row = this.row(user.id);
    if (!row) throw wrong();
    const now = Date.now();
    if (row.locked_until > now) throw tooMany(row.locked_until - now);

    // Every fifth wrong code in a row waits twice as long, up to an hour. Kept in the database, so a restart doesn't reset it.
    const fails = row.fails + 1;
    const wait = fails % 5 === 0 ? Math.min(60, 5 * 2 ** (fails / 5 - 1)) * MINUTE : 0;
    this.db.prepare('UPDATE two_step SET fails = ?, locked_until = ? WHERE user_id = ?').run(fails, wait ? now + wait : 0, user.id);

    const given = tidy(code);
    if (/^\d{6}$/.test(given)) {
      let secret: Buffer;
      try {
        secret = this.vault.open(row.secret, user.id);
      } catch {
        throw new UserError(500, 'no_key', "The app codes can't be checked because the server's key file changed. Use a recovery code, or ask an admin to reset two-step sign-in.");
      }
      const step = matchStep(secret, given, row.last_step);
      if (step !== null) {
        this.db.prepare('UPDATE two_step SET last_step = ?, fails = 0, locked_until = 0 WHERE user_id = ?').run(step, user.id);
        return;
      }
    } else if (/^[A-Z2-7]{16}$/.test(given)) {
      const used = this.db.prepare('DELETE FROM recovery_codes WHERE user_id = ? AND code_hash = ?').run(user.id, hashCode(given));
      if (used.changes === 1) {
        this.db.prepare('UPDATE two_step SET fails = 0, locked_until = 0 WHERE user_id = ?').run(user.id);
        writeLog(this.db, user, `Used a recovery code. ${this.codesLeft(user.id)} left`);
        return;
      }
    }
    if (wait) writeLog(this.db, user, 'Two-step sign-in paused after 5 wrong codes', false);
    throw wrong();
  }
}
