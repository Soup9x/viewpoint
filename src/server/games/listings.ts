import { randomBytes } from 'node:crypto';
import type { Game, GameChannel, GameSettings, GamesView } from '../../shared/types.ts';
import { catalogAt } from '../catalog.ts';
import { getSetting, setSetting, type Db } from '../db.ts';
import { UserError } from '../errors.ts';
import { Vault } from '../vault.ts';
import { channelKey, nationalNumber } from './numbers.ts';
import { airingsOn, ListingsError, type Airing } from './sportsdb.ts';

const HOUR = 3_600_000;
/** Listings give a start but no end, so a game stays in the list this long. */
const KEEP_STARTED = 4 * HOUR;
const AHEAD = 24 * HOUR;
const REFRESH = HOUR;
const RETRY = 5 * 60_000;

const KEY = 'games.key';
const NUMBERS = 'games.numbers';
/** Always offered in the settings, because their numbers differ by city. */
const LOCAL = ['ABC', 'CBS', 'FOX', 'NBC'];

/** What games are on and which channel has them. Contacts nothing until an admin adds a key, and never a box. */
export class Listings {
  private db: Db;
  private vault: Vault;
  private sample: boolean;
  private fetch: typeof fetch;
  private airings: Airing[] = [];
  private updatedAt: number | null = null;
  private triedAt = 0;
  private problem: string | null = null;

  /** `sample` shows made-up games. Without a vault, the key only lasts until a restart. */
  constructor(db: Db, { sample = false, vault = new Vault(randomBytes(32)), fetcher = fetch }: { sample?: boolean; vault?: Vault; fetcher?: typeof fetch } = {}) {
    this.db = db;
    this.sample = sample;
    this.vault = vault;
    this.fetch = fetcher;
  }

  private key(): string | null {
    const saved = getSetting(this.db, KEY);
    if (!saved) return null;
    try {
      return this.vault.open(saved, KEY).toString();
    } catch {
      // The database was restored without its key file, so the key has to be entered again.
      return null;
    }
  }

  get on() {
    return this.sample || this.key() !== null;
  }

  private numbers(): Record<string, string | null> {
    return JSON.parse(getSetting(this.db, NUMBERS) ?? '{}') as Record<string, string | null>;
  }

  view(): GamesView {
    const now = Date.now();
    if (this.sample) return { source: 'sample', games: sampleGames(now), updatedAt: now, problem: null };
    if (!this.on) return { source: 'off', games: [], updatedAt: null, problem: null };
    const own = this.numbers();
    const games = new Map<string, Game>();
    for (const a of this.airings) {
      if (a.startsAt < now - KEEP_STARTED || a.startsAt > now + AHEAD) continue;
      const game = games.get(a.gameId) ?? { id: a.gameId, title: a.title, sport: a.sport, startsAt: a.startsAt, channels: [] };
      if (!game.channels.some((c) => c.name === a.channel)) game.channels.push({ name: a.channel, number: numberOf(a.channel, own) });
      games.set(a.gameId, game);
    }
    return { source: 'live', games: sorted([...games.values()]), updatedAt: this.updatedAt, problem: this.problem };
  }

  /** Never includes the key. */
  settings(): GameSettings {
    const own = this.numbers();
    const names = new Map<string, string>();
    for (const name of [...LOCAL, ...this.airings.map((a) => a.channel)]) {
      if (!names.has(channelKey(name))) names.set(channelKey(name), name);
    }
    const channels: GameChannel[] = [...names.values()].map((name) => ({ name, number: numberOf(name, own) }));
    return { connected: this.key() !== null, sample: this.sample, channels: channels.sort((a, b) => a.name.localeCompare(b.name)) };
  }

  setNumbers(channels: GameChannel[]) {
    const own = this.numbers();
    for (const { name, number } of channels) {
      const key = channelKey(name);
      if (!key) continue;
      if (number === nationalNumber(key)) delete own[key];
      else own[key] = number;
    }
    setSetting(this.db, NUMBERS, JSON.stringify(own));
  }

  /** Tries the key before saving it. */
  async connect(key: string) {
    if (this.sample) throw new UserError(409, 'practice', "Practice mode only shows made-up games, so it can't connect.");
    if (key === '3' || key === '123') {
      throw new UserError(400, 'invalid', 'That is the free test key, which only returns one game. Use the key from a paid plan.');
    }
    try {
      await this.load(key);
    } catch (err) {
      if (err instanceof ListingsError) throw new UserError(502, 'listings', err.message);
      throw err;
    }
    setSetting(this.db, KEY, this.vault.seal(Buffer.from(key), KEY));
  }

  disconnect() {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(KEY);
    this.airings = [];
    this.updatedAt = null;
    this.problem = null;
    this.triedAt = 0;
  }

  private async load(key: string) {
    const now = Date.now();
    // Days are in UTC, so an evening game in the US is often on tomorrow's page.
    const days = new Set([now - KEEP_STARTED, now, now + AHEAD].map((at) => new Date(at).toISOString().slice(0, 10)));
    const airings: Airing[] = [];
    for (const day of days) airings.push(...(await airingsOn(day, key, this.fetch)));
    this.airings = airings;
    this.updatedAt = now;
    this.triedAt = now;
    this.problem = null;
  }

  /** Call often. It asks for new listings once an hour, or a few minutes after a failure. */
  async poll() {
    const key = this.sample ? null : this.key();
    const wait = this.problem ? RETRY : REFRESH;
    if (!key || Date.now() - this.triedAt < wait) return;
    this.triedAt = Date.now();
    try {
      await this.load(key);
    } catch (err) {
      if (!(err instanceof ListingsError)) throw err;
      this.problem = err.message;
    }
    // An admin may have disconnected while we were asking.
    if (this.key() === null) this.disconnect();
  }
}

function numberOf(name: string, own: Record<string, string | null>): string | null {
  const key = channelKey(name);
  return Object.hasOwn(own, key) ? own[key]! : nationalNumber(key);
}

const sorted = (games: Game[]) => games.sort((a, b) => a.startsAt - b.startsAt || a.title.localeCompare(b.title));

function sampleGames(now: number): Game[] {
  return sorted(
    catalogAt(now).channels.flatMap((c) =>
      [c.now, c.next]
        .filter((p) => p.game)
        .map((p) => ({ id: `${c.id}:${p.startsAt}`, title: p.title, sport: p.league, startsAt: p.startsAt, channels: [{ name: c.name, number: String(c.number) }] })),
    ),
  );
}
