import type { Server as HttpsServer } from 'node:https';
import { hostname, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildApp } from './app.ts';
import { AudioEngine } from './audio/engine.ts';
import { Sonos } from './audio/sonos.ts';
import { Auth, seedRoles } from './auth.ts';
import { openDb, writeLog } from './db.ts';
import { Simulator } from './devices.ts';
import { lan } from './drivers/index.ts';
import { Engine } from './engine.ts';
import { Listings } from './games/listings.ts';
import { Monitor } from './monitor.ts';
import { DEMO_PASSWORD, DEMO_PIN, firstRoom, seedDemo } from './seed.ts';
import { ServerLog } from './server-log.ts';
import { buildingAddress, loadCertificates, secureFront } from './tls.ts';
import { Trusted } from './trusted.ts';
import { openVault } from './vault.ts';

const { values: args } = parseArgs({
  options: {
    /** Throwaway data with ready-made accounts. */
    demo: { type: 'boolean', default: false },
    /** Let phones and tablets on the same network connect. */
    lan: { type: 'boolean', default: false },
    /** Preview channel and event picking in the demo. It comes after launch. */
    channels: { type: 'boolean', default: false },
    port: { type: 'string', default: process.env.PORT ?? '8080' },
  },
});

// The demo forgets everything, so its log does too.
const dataDir = args.demo ? undefined : dirname(process.env.VIEWPOINT_DB ?? 'data/viewpoint.db');
const serverLog = new ServerLog(dataDir && join(dataDir, 'logs'));
serverLog.capture();

const dbFile = args.demo ? ':memory:' : (process.env.VIEWPOINT_DB ?? 'data/viewpoint.db');
const db = openDb(dbFile);
if (args.demo) {
  await seedDemo(db, new Auth(db));
} else {
  seedRoles(db);
  if (!db.prepare('SELECT 1 FROM areas LIMIT 1').get()) firstRoom(db);
}

// Real installs always encrypt. The demo has nothing to protect, and a browser would only warn about it.
const behindHttps = process.env.VIEWPOINT_HTTPS === '1';
const encrypted = !args.demo && !behindHttps;
const keys = join(dirname(dbFile), 'keys');
const addresses = Object.values(networkInterfaces()).flatMap((list) => list ?? []);
const certificates = () =>
  loadCertificates(keys, [...(process.env.VIEWPOINT_HOSTS ?? '').split(','), hostname(), ...addresses.map((a) => a.address)]);
const tls = encrypted ? certificates() : undefined;
const trusted = tls && new Trusted({
  dir: keys,
  log: (what, ok) => writeLog(db, null, what, ok),
  // In a container, only the installer knows the real address. It lists that one first.
  serverAddress: buildingAddress([
    ...(process.env.VIEWPOINT_HOSTS ?? '').split(','),
    ...(process.env.VIEWPOINT_CONTAINER === '1' ? [] : addresses.map((a) => a.address)),
  ]),
});

const vault = args.demo ? undefined : openVault(keys);
const engine = new Engine(db, args.demo ? new Simulator() : null, { channels: args.channels, network: args.demo ? null : lan, ...(vault && { vault }) });
// Demo speakers are pretend. Otherwise, only speakers an admin adds are ever contacted.
const audio = new AudioEngine(db, { simulated: args.demo, sonos: new Sonos(db, vault) });
// Asks the listings service for games only after an admin adds a key. The demo's games are made up.
const games = new Listings(db, { sample: args.demo, ...(vault && { vault }) });
const monitor = new Monitor({ engine, log: serverLog, ...(dataDir && { dataDir, dbFile }) });
serverLog.started(monitor.build.version);
const { app, auth, setupCode, schedules } = await buildApp({
  db,
  engine,
  audio,
  games,
  serverLog,
  monitor,
  demo: args.demo,
  webRoot: fileURLToPath(new URL('../../dist', import.meta.url)),
  behindHttps,
  ...(tls && { certificates: tls }),
  ...(trusted && { trusted }),
  ...(vault && { vault }),
});

const pollGames = () => games.poll().catch((err: unknown) => console.error(err));
void pollGames();
const gamesPoller = setInterval(pollGames, 60_000);

let polling = false;
const poller = setInterval(async () => {
  if (polling) return;
  polling = true;
  try {
    await engine.poll();
  } catch (err) {
    console.error(err);
  } finally {
    polling = false;
  }
}, 4000);

const audioPoller = setInterval(() => audio.poll().catch((err: unknown) => console.error(err)), 1000);

const scheduler = setInterval(() => {
  try {
    schedules.tick();
  } catch (err) {
    console.error(err);
  }
}, 5000);

const port = Number(args.port);
const host = args.lan ? '0.0.0.0' : '127.0.0.1';
const front = tls ? secureFront(app.server as HttpsServer) : null;
let renewer: NodeJS.Timeout | undefined;
if (front) {
  await app.ready();
  await new Promise<void>((resolve, reject) => front.once('error', reject).listen(port, host, resolve));
  renewer = setInterval(() => {
    try {
      const { key, cert } = certificates();
      (app.server as HttpsServer).setSecureContext({ key, cert, minVersion: 'TLSv1.2' });
    } catch (err) {
      console.error(err);
    }
  }, 12 * 3600_000);
  trusted?.watch();
} else {
  await app.listen({ port, host });
}
const scheme = tls ? 'https' : 'http';

const { n: real } = db.prepare('SELECT (SELECT COUNT(*) FROM tv_links) + (SELECT COUNT(*) FROM ir_links) AS n').get() as { n: number };
const running = `Viewpoint is running. ${real ? `Real TVs connected: ${real}.` : args.demo ? 'This is the demo, so every TV is made up.' : 'Connect your TVs in Setup.'}`;
if (process.env.VIEWPOINT_CONTAINER === '1') {
  // Addresses in here belong to the container, so the installer prints the real one.
  console.log(`\n${running}`);
} else {
  console.log(`\n${running}\n\n  This computer:  ${scheme}://localhost:${port}`);
  if (args.lan) {
    for (const net of addresses) {
      if (net.family === 'IPv4' && !net.internal) console.log(`  Same network:   ${scheme}://${net.address}:${port}`);
    }
  }
}
if (tls) console.log(`\n  Certificate fingerprint: ${tls.fingerprint}`);
if (args.demo) {
  console.log(`\n  Sign in as admin, manager, shift or staff.\n  Password: ${DEMO_PASSWORD}   PIN: ${DEMO_PIN}\n  Everything resets when you stop it.\n`);
} else if (!auth.hasUsers()) {
  console.log(`\n  First-time setup code: ${setupCode}\n`);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    clearInterval(gamesPoller);
    clearInterval(poller);
    clearInterval(audioPoller);
    clearInterval(scheduler);
    clearInterval(renewer);
    trusted?.close();
    front?.close();
    await app.close();
    await engine.idle();
    engine.close();
    await audio.idle();
    db.close();
    serverLog.stopped();
    process.exit(0);
  });
}
