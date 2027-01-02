import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

/** Each entry upgrades the database by one version. Only ever add to the end. */
const MIGRATIONS = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE areas (
    id TEXT PRIMARY KEY, name TEXT NOT NULL,
    x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL
  ) STRICT;
  CREATE TABLE screens (
    id TEXT PRIMARY KEY, name TEXT NOT NULL,
    area_id TEXT NOT NULL REFERENCES areas(id),
    x REAL NOT NULL, y REAL NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('single','group')),
    house_audio INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE tvs (
    id TEXT PRIMARY KEY,
    screen_id TEXT NOT NULL REFERENCES screens(id) ON DELETE CASCADE,
    name TEXT NOT NULL, brand TEXT NOT NULL, control TEXT NOT NULL,
    power INTEGER NOT NULL DEFAULT 0, input INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE boxes (
    id TEXT PRIMARY KEY,
    screen_id TEXT NOT NULL REFERENCES screens(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, input INTEGER NOT NULL, control TEXT NOT NULL,
    content_id TEXT, sort INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE presets (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, items TEXT NOT NULL, sort INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE roles (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, rank INTEGER NOT NULL,
    permissions TEXT NOT NULL, area_scoped INTEGER NOT NULL, builtin INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL, must_change INTEGER NOT NULL DEFAULT 0,
    pin_hash TEXT, pin_fails INTEGER NOT NULL DEFAULT 0, pin_locked_until INTEGER NOT NULL DEFAULT 0,
    role_id TEXT NOT NULL REFERENCES roles(id),
    area_ids TEXT NOT NULL DEFAULT '[]', grants TEXT NOT NULL DEFAULT '[]', denies TEXT NOT NULL DEFAULT '[]',
    active INTEGER NOT NULL DEFAULT 1
  ) STRICT;
  CREATE TABLE tablets (
    id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tablet_id TEXT REFERENCES tablets(id) ON DELETE CASCADE,
    via TEXT NOT NULL, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE log (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, user_id TEXT, who TEXT NOT NULL,
    what TEXT NOT NULL, ok INTEGER NOT NULL DEFAULT 1
  ) STRICT;
  CREATE INDEX log_at ON log(at);
  `,
  `
  CREATE TABLE fixtures (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL,
    x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL, sort INTEGER NOT NULL
  ) STRICT;
  `,
  `
  CREATE TABLE two_step (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    secret TEXT NOT NULL, last_step INTEGER NOT NULL,
    fails INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE recovery_codes (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL, PRIMARY KEY (user_id, code_hash)
  ) STRICT;
  `,
  `
  CREATE TABLE audio_zones (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, area_id TEXT,
    address TEXT NOT NULL, ref TEXT NOT NULL, sort INTEGER NOT NULL
  ) STRICT;
  `,
  // Real TVs on the network. A TV without a row in this table or the next isn't connected.
  `
  CREATE TABLE tv_links (
    tv_id TEXT PRIMARY KEY REFERENCES tvs(id) ON DELETE CASCADE,
    protocol TEXT NOT NULL, host TEXT NOT NULL UNIQUE,
    secret TEXT, macs TEXT NOT NULL, model TEXT NOT NULL
  ) STRICT;
  `,
  // Real TVs reached by infrared, through one output of a gateway on the network.
  `
  CREATE TABLE ir_links (
    tv_id TEXT PRIMARY KEY REFERENCES tvs(id) ON DELETE CASCADE,
    codes TEXT NOT NULL, host TEXT NOT NULL, output INTEGER NOT NULL,
    UNIQUE (host, output)
  ) STRICT;
  `,
  // Sound in presets, and schedules.
  `
  ALTER TABLE presets ADD COLUMN sound TEXT NOT NULL DEFAULT '[]';
  CREATE TABLE schedules (
    id TEXT PRIMARY KEY, name TEXT NOT NULL,
    preset_id TEXT REFERENCES presets(id) ON DELETE CASCADE,
    days TEXT NOT NULL, time TEXT NOT NULL, active INTEGER NOT NULL,
    handled INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE special_days (
    date TEXT PRIMARY KEY, name TEXT NOT NULL, closed INTEGER NOT NULL, changes TEXT NOT NULL
  ) STRICT;
  `,
];

export function openDb(file: string): Db {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = row.user_version; v < MIGRATIONS.length; v++) {
    tx(db, () => {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  return db;
}

/** Runs `fn` as one all-or-nothing change. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export const newId = (prefix: string) => `${prefix}_${randomBytes(8).toString('hex')}`;

export function getSetting(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setSetting(db: Db, key: string, value: string) {
  db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function writeLog(db: Db, who: { id: string; name: string } | null, what: string, ok = true) {
  db.prepare('INSERT INTO log (at, user_id, who, what, ok) VALUES (?, ?, ?, ?, ?)').run(
    Date.now(),
    who?.id ?? null,
    who?.name ?? 'Viewpoint',
    what,
    ok ? 1 : 0,
  );
}
