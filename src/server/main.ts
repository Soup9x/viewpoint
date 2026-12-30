import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildApp } from './app.ts';
import { Auth, seedRoles } from './auth.ts';
import { openDb } from './db.ts';
import { Simulator } from './devices.ts';
import { lan } from './drivers/index.ts';
import { Engine } from './engine.ts';
import { DEMO_PASSWORD, DEMO_PIN, seedDemo, seedSite } from './seed.ts';

const { values: args } = parseArgs({
  options: {
    /** Throwaway data with ready-made accounts. */
    demo: { type: 'boolean', default: false },
    /** Let phones and tablets on the same network connect. */
    lan: { type: 'boolean', default: false },
    /** Preview channel and event picking, which comes after launch. */
    channels: { type: 'boolean', default: false },
    port: { type: 'string', default: process.env.PORT ?? '8080' },
  },
});

const dbFile = args.demo ? ':memory:' : (process.env.VIEWPOINT_DB ?? 'data/viewpoint.db');
const db = openDb(dbFile);
if (args.demo) {
  await seedDemo(db, new Auth(db));
} else {
  seedRoles(db);
  if (!db.prepare('SELECT 1 FROM areas LIMIT 1').get()) seedSite(db);
}

const engine = new Engine(db, new Simulator(), { channels: args.channels, network: args.demo ? null : lan });
const { app, auth, setupCode } = await buildApp({
  db,
  engine,
  demo: args.demo,
  webRoot: fileURLToPath(new URL('../../dist', import.meta.url)),
  secureCookies: process.env.VIEWPOINT_HTTPS === '1',
});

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

const port = Number(args.port);
await app.listen({ port, host: args.lan ? '0.0.0.0' : '127.0.0.1' });

const { n: real } = db.prepare('SELECT (SELECT COUNT(*) FROM tv_links) + (SELECT COUNT(*) FROM ir_links) AS n').get() as { n: number };
const running = `Viewpoint is running. ${real ? `Real TVs connected: ${real}.` : 'Every TV is simulated until you connect one in Setup.'}`;
if (process.env.VIEWPOINT_CONTAINER === '1') {
  // Addresses in here belong to the container, so the installer prints the real one.
  console.log(`\n${running}`);
} else {
  console.log(`\n${running}\n\n  This computer:  http://localhost:${port}`);
  if (args.lan) {
    for (const list of Object.values(networkInterfaces())) {
      for (const net of list ?? []) {
        if (net.family === 'IPv4' && !net.internal) console.log(`  Same network:   http://${net.address}:${port}`);
      }
    }
  }
}
if (args.demo) {
  console.log(`\n  Sign in as admin, manager, shift or staff.\n  Password: ${DEMO_PASSWORD}   PIN: ${DEMO_PIN}\n  Everything resets when you stop it.\n`);
} else if (!auth.hasUsers()) {
  console.log(`\n  First-time setup code: ${setupCode}\n`);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    clearInterval(poller);
    await app.close();
    await engine.idle();
    engine.close();
    db.close();
    process.exit(0);
  });
}
