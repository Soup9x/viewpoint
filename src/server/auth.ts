import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { ALL_PERMISSIONS, PASSWORD_ONLY, type Me, type Permission, type Role } from '../shared/types.ts';
import { newId, writeLog, type Db } from './db.ts';
import { UserError } from './errors.ts';
import { Limiter, tooMany } from './limiter.ts';
import { TwoStep } from './two-step.ts';
import { Vault } from './vault.ts';

const MINUTE = 60_000;
export const PASSWORD_SESSION = 7 * 24 * 60 * MINUTE;
export const PIN_SESSION = 12 * 60 * MINUTE;
/** A shared tablet goes back to the name list after this long without a touch. */
export const PIN_IDLE = 15 * MINUTE;
/** How long someone has to type the code after their password. */
const TICKET_TIME = 5 * MINUTE;

const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

const derive = (secret: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(secret, salt, 32, SCRYPT, (err, key) => (err ? reject(err) : resolve(key))),
  );

export async function hashSecret(secret: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}.${(await derive(secret, salt)).toString('base64')}`;
}

export async function checkSecret(secret: string, stored: string): Promise<boolean> {
  const [salt = '', key = ''] = stored.split('.');
  const expected = Buffer.from(key, 'base64');
  const actual = await derive(secret, Buffer.from(salt, 'base64'));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const DUMMY = await hashSecret(randomBytes(16).toString('hex'));

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** The signed-in person, plus what the server needs to check their requests. */
export interface Actor extends Me {
  areaIds: string[] | null;
  sessionHash: string;
  /** This session was opened with a code, not only a password or PIN. */
  verified: boolean;
  signedInAt: number;
}

/** Where a sign-in comes from. `outside` means through a Cloudflare tunnel, not the bar's own network. */
export interface Origin {
  address: string;
  outside: boolean;
}

type Via = 'password' | 'two-step' | 'pin';

export interface UserRecord {
  id: string;
  name: string;
  username: string;
  password_hash: string;
  must_change: number;
  pin_hash: string | null;
  pin_fails: number;
  pin_locked_until: number;
  role_id: string;
  area_ids: string;
  grants: string;
  denies: string;
  active: number;
}

interface RoleRecord {
  id: string;
  name: string;
  rank: number;
  permissions: string;
  area_scoped: number;
}

export const toRole = (r: RoleRecord): Role => ({
  id: r.id,
  name: r.name,
  rank: r.rank,
  permissions: r.id === 'admin' ? [...ALL_PERMISSIONS] : (JSON.parse(r.permissions) as Permission[]),
  areaScoped: r.area_scoped === 1,
});

export const listRoles = (db: Db): Role[] =>
  (db.prepare('SELECT * FROM roles ORDER BY rank DESC, name').all() as unknown as RoleRecord[]).map(toRole);

export function getRole(db: Db, id: string): Role {
  const row = db.prepare('SELECT * FROM roles WHERE id = ?').get(id) as unknown as RoleRecord | undefined;
  if (!row) throw new UserError(404, 'not_found', 'That role no longer exists.');
  return toRole(row);
}

export const getUser = (db: Db, id: string) =>
  db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRecord | undefined;

/** Admin is the only role every install has. It can't be edited or deleted. */
export function seedRoles(db: Db) {
  db.exec("INSERT OR IGNORE INTO roles VALUES ('admin', 'Admin', 100, '[]', 0, 1)");
}

function permissionsOf(user: UserRecord, role: Role): Permission[] {
  if (role.id === 'admin') return role.permissions;
  const set = new Set([...role.permissions, ...(JSON.parse(user.grants) as Permission[])]);
  for (const p of JSON.parse(user.denies) as Permission[]) set.delete(p);
  return ALL_PERMISSIONS.filter((p) => set.has(p));
}

export class Auth {
  private db: Db;
  readonly twoStep: TwoStep;
  private tries = new Limiter(5);
  private outsideTries = new Limiter(30);
  /** People who gave the right password and still owe a code. */
  private tickets = new Map<string, { userId: string; passwordHash: string; until: number }>();

  constructor(db: Db, vault = new Vault(randomBytes(32))) {
    this.db = db;
    this.twoStep = new TwoStep(db, vault);
  }

  hasUsers() {
    return this.db.prepare('SELECT 1 FROM users LIMIT 1').get() !== undefined;
  }

  async createUser(input: {
    name: string;
    username: string;
    password: string;
    roleId: string;
    areaIds?: string[];
    grants?: Permission[];
    denies?: Permission[];
    mustChange?: boolean;
    pin?: string;
  }): Promise<string> {
    const passwordHash = await hashSecret(input.password);
    const pinHash = input.pin ? await hashSecret(input.pin) : null;
    const id = newId('u');
    if (this.db.prepare('SELECT 1 FROM users WHERE username = ?').get(input.username)) {
      throw new UserError(409, 'taken', 'That username is already in use.');
    }
    this.db
      .prepare(
        `INSERT INTO users (id, name, username, password_hash, must_change, pin_hash, role_id, area_ids, grants, denies)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.username,
        passwordHash,
        input.mustChange ? 1 : 0,
        pinHash,
        input.roleId,
        JSON.stringify(input.areaIds ?? []),
        JSON.stringify(input.grants ?? []),
        JSON.stringify(input.denies ?? []),
      );
    return id;
  }

  /** Checks a password, slowing down anyone who keeps guessing. */
  async checkPassword(username: string, password: string, from: Origin): Promise<UserRecord> {
    const name = username.toLowerCase();
    const key = `${from.address}|${name}`;
    const user = this.db.prepare('SELECT * FROM users WHERE username = ?').get(username) as unknown as
      | UserRecord
      | undefined;
    // Outside, one attacker can use many addresses, so tries at one account are also counted together.
    // Kept apart from the bar's own network, so nobody outside can lock staff out.
    const here = this.tries.count(key);
    const paused = (from.outside && this.outsideTries.count(name)) || here;
    if (paused && user) writeLog(this.db, null, `Too many wrong passwords for ${user.name}. Sign-in is paused for a while`, false);

    const ok = await checkSecret(password, user?.password_hash ?? DUMMY);
    if (!user || !ok || !user.active) {
      throw new UserError(401, 'bad_login', "That username and password don't match.");
    }
    this.tries.clear(key);
    this.outsideTries.clear(name);
    return user;
  }

  /** Signs someone in, or returns a short-lived ticket when a code is needed too. */
  async signInWithPassword(username: string, password: string, from: Origin): Promise<{ token: string } | { ticket: string }> {
    const user = await this.checkPassword(username, password, from);
    this.db.prepare('UPDATE users SET pin_fails = 0, pin_locked_until = 0 WHERE id = ?').run(user.id);
    if (this.twoStep.isOn(user.id)) {
      const now = Date.now();
      for (const [old, t] of this.tickets) if (t.until < now) this.tickets.delete(old);
      const ticket = newToken();
      this.tickets.set(hashToken(ticket), { userId: user.id, passwordHash: user.password_hash, until: now + TICKET_TIME });
      return { ticket };
    }
    if (from.outside) {
      throw new UserError(403, 'two_step_needed', "Signing in from outside needs two-step sign-in. Turn it on while you're on the bar's network.");
    }
    return { token: this.startSession(user.id, 'password', null) };
  }

  finishSignIn(ticket: string, code: string): string {
    const hash = hashToken(ticket);
    const held = this.tickets.get(hash);
    const user = held && getUser(this.db, held.userId);
    if (!held || held.until < Date.now() || !user?.active || user.password_hash !== held.passwordHash) {
      this.tickets.delete(hash);
      throw new UserError(401, 'expired', 'That took too long. Enter your password again.');
    }
    this.twoStep.check(user, code);
    this.tickets.delete(hash);
    return this.startSession(user.id, 'two-step', null);
  }

  async signInWithPin(userId: string, pin: string, tabletId: string): Promise<string> {
    const now = Date.now();
    const user = getUser(this.db, userId);
    if (!user?.active || !user.pin_hash) throw new UserError(401, 'bad_pin', "That PIN didn't work.");
    if (user.must_change) throw new UserError(403, 'need_password', 'Sign in with your password first to choose a new one.');
    if (user.pin_fails >= 10) {
      throw new UserError(429, 'pin_off', 'Too many wrong PINs. Sign in with your password to turn it back on.');
    }
    if (user.pin_locked_until > now) throw tooMany(user.pin_locked_until - now);
    const fails = user.pin_fails + 1;
    this.db
      .prepare('UPDATE users SET pin_fails = ?, pin_locked_until = ? WHERE id = ?')
      .run(fails, fails % 5 === 0 ? now + 5 * MINUTE : 0, userId);
    if (!(await checkSecret(pin, user.pin_hash))) throw new UserError(401, 'bad_pin', "That PIN didn't work.");
    this.db.prepare('UPDATE users SET pin_fails = 0, pin_locked_until = 0 WHERE id = ?').run(userId);
    return this.startSession(userId, 'pin', tabletId);
  }

  startSession(userId: string, via: Via, tabletId: string | null): string {
    const token = newToken();
    const now = Date.now();
    this.db.prepare('DELETE FROM sessions WHERE created_at < ?').run(now - PASSWORD_SESSION);
    this.db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)').run(hashToken(token), userId, tabletId, via, now, now);
    return token;
  }

  /** Looks up a session. `touch` marks real activity, which keeps a tablet session open. */
  actor(sessionHash: string, touch: boolean): Actor | null {
    const s = this.db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sessionHash) as
      | { user_id: string; via: Via; created_at: number; seen_at: number }
      | undefined;
    if (!s) return null;
    const now = Date.now();
    const user = getUser(this.db, s.user_id);
    const expired =
      s.via === 'pin'
        ? now - s.created_at > PIN_SESSION || now - s.seen_at > PIN_IDLE
        : now - s.created_at > PASSWORD_SESSION;
    if (expired || !user?.active) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sessionHash);
      return null;
    }
    if (touch && now - s.seen_at > 10_000) {
      this.db.prepare('UPDATE sessions SET seen_at = ? WHERE token_hash = ?').run(now, sessionHash);
    }
    const role = getRole(this.db, user.role_id);
    const twoStep = this.twoStep.isOn(user.id);
    let permissions = permissionsOf(user, role);
    if (s.via === 'pin') permissions = permissions.filter((p) => !PASSWORD_ONLY.includes(p));
    return {
      id: user.id,
      name: user.name,
      roleId: role.id,
      roleName: role.name,
      rank: role.rank,
      permissions,
      via: s.via === 'pin' ? 'pin' : 'password',
      verified: s.via === 'two-step',
      signedInAt: s.created_at,
      mustChangePassword: user.must_change === 1,
      twoStep,
      // A PIN only works on a tablet an admin approved, so the tablet is already the second step.
      mustSetUpTwoStep: s.via !== 'pin' && !twoStep && this.twoStep.isRequired(role.id),
      hasPin: user.pin_hash !== null,
      areaIds: role.areaScoped ? (JSON.parse(user.area_ids) as string[]) : null,
      sessionHash,
    };
  }

  /** Turning on two-step sign-in proves it for the session that did it, and signs out every other one. */
  markVerified(actor: Actor) {
    this.db.prepare("UPDATE sessions SET via = 'two-step' WHERE token_hash = ?").run(actor.sessionHash);
    this.endAllSessions(actor.id, actor.sessionHash);
  }

  endSession(sessionHash: string) {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sessionHash);
  }

  endAllSessions(userId: string, except = '') {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, except);
  }
}

export function need(actor: Actor, permission: Permission) {
  if (actor.permissions.includes(permission)) return;
  if (actor.via === 'pin' && PASSWORD_ONLY.includes(permission)) {
    throw new UserError(403, 'need_password', 'Sign in with your password to do this.');
  }
  throw new UserError(403, 'forbidden', "Your role doesn't allow this.");
}
