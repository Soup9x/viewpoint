import { randomBytes } from 'node:crypto';
import { AudioEngine } from '../src/server/audio/engine.ts';
import { Auth, seedRoles, type UserRecord } from '../src/server/auth.ts';
import { buildApp } from '../src/server/app.ts';
import { openDb } from '../src/server/db.ts';
import { Simulator } from '../src/server/devices.ts';
import type { TvNetwork } from '../src/server/drivers/index.ts';
import { Engine } from '../src/server/engine.ts';
import type { Monitor } from '../src/server/monitor.ts';
import { DEMO_PASSWORD, seedDemo } from '../src/server/seed.ts';
import { Vault } from '../src/server/vault.ts';
import type { ScreenView, Snapshot } from '../src/shared/types.ts';

export async function start(delay = 0, channels = true, demo = true, network: TvNetwork | null = null, vault = new Vault(randomBytes(32)), watch?: (engine: Engine) => Monitor) {
  const db = openDb(':memory:');
  if (demo) await seedDemo(db, new Auth(db));
  else seedRoles(db);
  // As in `main.ts`: pretend devices in the demo, and never beside real ones.
  const engine = new Engine(db, demo && !network ? new Simulator(delay) : null, { channels, network, vault });
  const audio = new AudioEngine(db);
  const { app, setupCode, schedules } = await buildApp({ db, engine, audio, demo, ...(watch && { monitor: watch(engine) }) });

  /** A browser: keeps its cookies between requests. */
  const browser = (extra: Record<string, string> = {}) => {
    const cookies: Record<string, string> = {};
    const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
      const res = await app.inject({
        method,
        url,
        cookies,
        headers: { 'x-viewpoint': '1', ...extra },
        ...(method === 'GET' ? {} : { payload: payload ?? {} }),
      });
      for (const c of res.cookies) {
        if (c.value) cookies[c.name] = c.value;
        else delete cookies[c.name];
      }
      return { status: res.statusCode, body: res.json() };
    };
    return {
      cookies,
      call,
      login: (username: string, password = DEMO_PASSWORD) => call('POST', '/api/login', { username, password }),
      state: async () => (await call('GET', '/api/state')).body as Snapshot,
      screen: async (id: string) =>
        ((await call('GET', '/api/state')).body as Snapshot).screens.find((s) => s.id === id) as ScreenView,
      apply: (changes: object[], confirmAudio = false) => call('POST', '/api/apply', { changes, confirmAudio }),
    };
  };
  const as = async (username: string) => {
    const b = browser();
    const res = await b.login(username);
    if (res.status !== 200) throw new Error(`login failed: ${JSON.stringify(res.body)}`);
    return b;
  };
  const user = (username: string) =>
    db.prepare('SELECT * FROM users WHERE username = ?').get(username) as unknown as UserRecord;
  return { db, engine, sim: engine.sim!, audio, schedules, app, setupCode, browser, as, user };
}
