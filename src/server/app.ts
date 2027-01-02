import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fastify, { type FastifyReply, type FastifyRequest, type FastifyServerFactory } from 'fastify';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer as createHttpServer, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { z } from 'zod';
import {
  ALL_PERMISSIONS,
  FIXTURES,
  IR_CODES,
  tileSize,
  type ScreenKind,
  type FixtureKind,
  LINK_PROTOCOLS,
  PLAN,
  type IrCodes,
  type LinkProtocol,
  type LiveState,
  type NearbyTv,
  type LogRow,
  type Permission,
  type Preset,
  type PresetItem,
  type PresetSound,
  type PlanPicture,
  type SessionInfo,
  type SampleLeft,
  type TabletRow,
  type TvLinkRow,
  type UserRow,
} from '../shared/types.ts';
import {
  Auth,
  PASSWORD_SESSION,
  checkSecret,
  getRole,
  getUser,
  hashSecret,
  hashToken,
  listRoles,
  need,
  newToken,
  type Actor,
  type Origin,
  type UserRecord,
} from './auth.ts';
import { AudioEngine } from './audio/engine.ts';
import { audioRoutes } from './audio/routes.ts';
import { consoleRoutes, isPhone } from './console.ts';
import { getSetting, newId, setSetting, tx, writeLog, type Db } from './db.ts';
import { DeviceProblem, NoAnswer } from './devices.ts';
import { isLocalAddress } from './discover.ts';
import type { Paired } from './drivers/lan.ts';
import type { Engine } from './engine.ts';
import { Listings } from './games/listings.ts';
import { gameRoutes } from './games/routes.ts';
import { UserError } from './errors.ts';
import { Limiter } from './limiter.ts';
import { Presets } from './presets.ts';
import { scheduleRoutes, Schedules } from './schedules.ts';
import { firstRoom, removeSample, sampleLeft } from './seed.ts';
import { Monitor } from './monitor.ts';
import { ServerLog } from './server-log.ts';
import type { Certificates } from './tls.ts';
import type { Trusted } from './trusted.ts';
import type { Vault } from './vault.ts';

export interface AppOptions {
  db: Db;
  engine: Engine;
  /** Left out: simulated speakers, so nothing real is contacted. */
  audio?: AudioEngine;
  /** Left out: no game listings, so nothing is contacted. */
  games?: Listings;
  webRoot?: string;
  demo?: boolean;
  /** Serve HTTPS with these. */
  certificates?: Certificates;
  /** Looks after a public certificate for a real domain name, used beside `certificates`. */
  trusted?: Trusted;
  /** Something in front of Viewpoint already serves HTTPS. */
  behindHttps?: boolean;
  /** Encrypts two-step secrets. Without one, they only last until a restart. */
  vault?: Vault;
  logger?: boolean;
  /** What the server console shows. Without them, it only knows what happened since this start. */
  serverLog?: ServerLog;
  monitor?: Monitor;
}


const id = z.string().min(1).max(64);
const name = z.string().trim().min(1, 'Enter a name.').max(40, 'Keep the name under 40 characters.');
const password = z.string().min(10, 'Use at least 10 characters for the password.').max(200);
const pin = z.string().regex(/^\d{4,8}$/, 'A PIN is 4 to 8 digits.');
const username = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9._-]{2,32}$/, 'Usernames use 2 to 32 letters, numbers, dots or dashes.');
const codeSchema = z.string().max(40);
const permission = z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]]);
const coord = z.number().min(0).max(PLAN.w);

/** Longest floor plan picture, as base64 text. The web app shrinks pictures well below this. */
const MAX_PICTURE = 4 * 1024 * 1024;

const changeSchema = z.object({
  screenId: id,
  power: z.boolean().optional(),
  tvIds: z.array(id).max(16).optional(),
  boxId: id.optional(),
  contentId: id.optional(),
});
const screenSchema = z.object({
  name,
  areaId: id,
  kind: z.enum(['single', 'group']),
  houseAudio: z.boolean(),
  tvs: z
    .array(
      z.object({
        id: id.optional(),
        name,
        brand: z.enum(['LG', 'Samsung', 'Hisense', 'Other']),
        control: z.enum(['network', 'ir']),
      }),
    )
    .min(1, 'Add at least one TV.')
    .max(16),
  boxes: z
    .array(
      z.object({
        id: id.optional(),
        kind: z.enum(['directv', 'everpass', 'roku']),
        input: z.number().int().min(1).max(8),
        control: z.enum(['network', 'cloud', 'ir']),
      }),
    )
    .max(8),
});
const userSchema = z.object({
  name,
  username,
  roleId: id,
  areaIds: z.array(id).max(50),
  grants: z.array(permission),
  denies: z.array(permission),
});

function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  throw new UserError(400, 'invalid', result.error.issues[0]?.message ?? 'Check what you entered.');
}

export async function buildApp(options: AppOptions) {
  const { db, engine } = options;
  const games = options.games ?? new Listings(db);
  const audio = options.audio ?? new AudioEngine(db);
  const presets = new Presets(engine, audio);
  const schedules = new Schedules(db, engine, presets);
  const auth = new Auth(db, options.vault);
  const { certificates, trusted } = options;
  const serverLog = options.serverLog ?? new ServerLog();
  const monitor = options.monitor ?? new Monitor({ engine, log: serverLog });
  const serverFactory: FastifyServerFactory<Server> = (handler) =>
    certificates
      ? createHttpsServer({
          key: certificates.key, cert: certificates.cert, minVersion: 'TLSv1.2', handshakeTimeout: 10_000,
          // Visitors using the real name get the public certificate. Everyone else gets Viewpoint's own.
          SNICallback: (host, done) => done(null, trusted?.contextFor(host)),
        }, handler)
      : createHttpServer(handler);
  const app = fastify({ logger: options.logger ?? false, bodyLimit: 256 * 1024, serverFactory });
  const setupCode = randomBytes(4).toString('hex');
  const secure = Boolean(certificates || options.behindHttps);
  const cookies = { httpOnly: true, sameSite: 'strict', path: '/', secure } as const;
  // Browsers only accept the __Host- prefix over HTTPS, so nothing on another address or port can plant one.
  const SESSION = secure ? '__Host-vp_session' : 'vp_session';
  const TABLET = secure ? '__Host-vp_tablet' : 'vp_tablet';
  /**
   * Cloudflare adds this header to everything it passes on, and a visitor can't remove it. Someone on the
   * bar's network could add it, but that only puts them under the stricter rules for outside.
   */
  const originOf = (req: FastifyRequest): Origin => {
    const visitor = req.headers['cf-connecting-ip'];
    return visitor === undefined ? { address: req.ip, outside: false } : { address: `outside ${String(visitor).slice(0, 64)}`, outside: true };
  };
  const insideOnly = (req: FastifyRequest) => {
    if (originOf(req).outside) throw new UserError(403, 'inside_only', "This only works on the bar's own network.");
  };
  const setupTries = new Limiter(5);
  const passwordTries = new Limiter(5);
  await app.register(cookie);

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    if (err instanceof UserError) {
      return reply.status(err.status).send({ code: err.code, message: err.message });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.status(err.statusCode).send({ code: 'invalid', message: 'That request was not valid.' });
    }
    req.log.error(err);
    // The route's pattern, not the address, which can hold ids.
    serverLog.add('error', `${req.method} ${req.routeOptions.url ?? 'unknown page'} failed: ${err.message}`, err);
    if (!options.logger) process.stderr.write(`${err.stack ?? err.message}\n`);
    return reply.status(500).send({ code: 'server', message: 'Something went wrong in Viewpoint. Try again.' });
  });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    // Only for the tunnel's address. On the bar's own, it would stop people opening Viewpoint before they trust its certificate.
    if (originOf(req).outside) reply.header('Strict-Transport-Security', 'max-age=31536000');
    if (!req.url.startsWith('/api/')) return;
    reply.header('Cache-Control', 'no-store');
    // Other websites can't add this header without permission, so they can't act as a signed-in person.
    if (req.method !== 'GET' && req.headers['x-viewpoint'] !== '1') {
      throw new UserError(403, 'forbidden', 'That request did not come from Viewpoint.');
    }
  });

  app.addHook('onResponse', async (req, reply) => {
    if (reply.statusCode !== 401 || !req.routeOptions.url?.startsWith('/api/login')) return;
    serverLog.add('warning', `Wrong sign-in from ${originOf(req).address}`);
  });

  const sessionHash = (req: FastifyRequest) => {
    const token = req.cookies[SESSION];
    return token ? hashToken(token) : null;
  };
  const tabletOf = (req: FastifyRequest) => {
    const token = req.cookies[TABLET];
    if (!token) return null;
    return (db.prepare('SELECT id, name FROM tablets WHERE token_hash = ?').get(hashToken(token)) ?? null) as
      | { id: string; name: string }
      | null;
  };
  const signedIn = (req: FastifyRequest, touch = true): Actor => {
    const hash = sessionHash(req);
    const actor = hash ? auth.actor(hash, touch) : null;
    if (!actor || (originOf(req).outside && !actor.verified)) throw new UserError(401, 'signed_out', 'Sign in to continue.');
    return actor;
  };
  /** Signed in, with nothing left to set up first. */
  const ready = (req: FastifyRequest, permission?: Permission): Actor => {
    const actor = signedIn(req);
    if (actor.mustChangePassword) throw new UserError(403, 'change_password', 'Choose a new password first.');
    if (actor.mustSetUpTwoStep) throw new UserError(403, 'set_up_two_step', 'Set up two-step sign-in first.');
    if (permission) need(actor, permission);
    return actor;
  };
  const setSession = (reply: FastifyReply, token: string) =>
    reply.setCookie(SESSION, token, { ...cookies, maxAge: PASSWORD_SESSION / 1000 });

  // ---- Signing in ----

  app.get('/api/session', async (req): Promise<SessionInfo> => {
    trusted?.visited(req.hostname);
    const hash = sessionHash(req);
    const { outside } = originOf(req);
    const actor = hash ? auth.actor(hash, false) : null;
    const tablet = outside ? null : tabletOf(req);
    let me: SessionInfo['me'] = null;
    if (actor && (actor.verified || !outside)) {
      const { areaIds: _areas, sessionHash: _hash, verified: _verified, signedInAt: _at, ...rest } = actor;
      me = rest;
    }
    return {
      needsSetup: !auth.hasUsers(),
      demo: options.demo ?? false,
      siteName: getSetting(db, 'siteName') ?? 'Viewpoint',
      me,
      tablet: tablet && {
        name: tablet.name,
        people: db
          .prepare('SELECT id, name FROM users WHERE active = 1 AND pin_hash IS NOT NULL ORDER BY name')
          .all() as { id: string; name: string }[],
      },
      certificate: certificates && !outside && !trusted?.covers(req.hostname) ? { fingerprint: certificates.fingerprint } : null,
      trustedName: me && trusted ? trusted.liveName() : null,
      addressProblem: me?.roleId === 'admin' ? (trusted?.warning() ?? null) : null,
    };
  });

  app.post('/api/setup', async (req, reply) => {
    const body = parse(z.object({ code: z.string().max(64), siteName: name, name, username, password }), req.body);
    insideOnly(req);
    if (auth.hasUsers()) throw new UserError(409, 'done', 'Viewpoint is already set up.');
    setupTries.count(req.ip);
    const given = Buffer.from(hashToken(body.code.trim()));
    if (!timingSafeEqual(given, Buffer.from(hashToken(setupCode)))) {
      await new Promise((r) => setTimeout(r, 1000));
      throw new UserError(403, 'bad_code', "That setup code isn't right. It's shown at the end of the install, or where the server was started.");
    }
    setSetting(db, 'siteName', body.siteName);
    const userId = await auth.createUser({ ...body, roleId: 'admin' });
    setSession(reply, auth.startSession(userId, 'password', null));
    return { ok: true };
  });

  app.post('/api/login', async (req, reply) => {
    const body = parse(z.object({ username: z.string().max(64), password: z.string().max(200) }), req.body);
    const result = await auth.signInWithPassword(body.username.trim(), body.password, originOf(req));
    if ('ticket' in result) return result;
    setSession(reply, result.token);
    return { ok: true };
  });

  app.post('/api/login-code', async (req, reply) => {
    const body = parse(z.object({ ticket: z.string().max(100), code: codeSchema }), req.body);
    setSession(reply, auth.finishSignIn(body.ticket, body.code));
    return { ok: true };
  });

  app.post('/api/login-pin', async (req, reply) => {
    const body = parse(z.object({ userId: id, pin }), req.body);
    insideOnly(req);
    const tablet = tabletOf(req);
    if (!tablet) throw new UserError(403, 'not_approved', 'PINs only work on approved tablets.');
    setSession(reply, await auth.signInWithPin(body.userId, body.pin, tablet.id));
    return { ok: true };
  });

  app.post('/api/logout', async (req, reply) => {
    const hash = sessionHash(req);
    if (hash) auth.endSession(hash);
    reply.clearCookie(SESSION, cookies);
    checkStreams();
    return { ok: true };
  });

  /** The app calls this while someone is using it, so an idle tablet can lock itself. */
  app.post('/api/touch', async (req) => {
    signedIn(req);
    return { ok: true };
  });

  /** Something a person holding a PIN session can't do. */
  const withPassword = (actor: Actor) => {
    if (actor.via !== 'password') throw new UserError(403, 'need_password', 'Sign in with your password to do this.');
  };
  /** Asks for the password again, so a phone left unlocked isn't enough to change how someone signs in. */
  const confirmPassword = async (actor: Actor, given: string) => {
    passwordTries.count(actor.id);
    if (!(await checkSecret(given, getUser(db, actor.id)!.password_hash))) {
      throw new UserError(403, 'bad_login', "Your current password isn't right.");
    }
    passwordTries.clear(actor.id);
  };

  app.post('/api/me/password', async (req) => {
    const actor = signedIn(req);
    const body = parse(z.object({ current: z.string().max(200), password }), req.body);
    withPassword(actor);
    await confirmPassword(actor, body.current);
    if (body.current === body.password) throw new UserError(400, 'invalid', 'Choose a password you are not using now.');
    const hash = await hashSecret(body.password);
    db.prepare('UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?').run(hash, actor.id);
    auth.endAllSessions(actor.id, actor.sessionHash);
    writeLog(db, actor, 'Changed their password');
    checkStreams();
    return { ok: true };
  });

  app.post('/api/me/pin', async (req) => {
    const actor = ready(req);
    const body = parse(z.object({ pin: pin.nullable() }), req.body);
    withPassword(actor);
    const hash = body.pin ? await hashSecret(body.pin) : null;
    db.prepare('UPDATE users SET pin_hash = ?, pin_fails = 0, pin_locked_until = 0 WHERE id = ?').run(hash, actor.id);
    writeLog(db, actor, body.pin ? 'Set their PIN' : 'Removed their PIN');
    return { ok: true };
  });

  // ---- Two-step sign-in ----

  /** Works before the rest of the app does, because an admin can require it at the first sign-in. */
  const choosingTwoStep = (req: FastifyRequest) => {
    const actor = signedIn(req);
    if (actor.mustChangePassword) throw new UserError(403, 'change_password', 'Choose a new password first.');
    withPassword(actor);
    return actor;
  };

  app.get('/api/me/two-step', async (req) => {
    const actor = choosingTwoStep(req);
    return { codesLeft: auth.twoStep.codesLeft(actor.id), required: auth.twoStep.isRequired(actor.roleId) };
  });

  app.post('/api/me/two-step/start', async (req) => {
    const actor = choosingTwoStep(req);
    const body = parse(z.object({ password: z.string().max(200).optional() }), req.body);
    if (body.password !== undefined) await confirmPassword(actor, body.password);
    else if (Date.now() - actor.signedInAt > 10 * 60_000) throw new UserError(403, 'confirm_password', 'Enter your password to continue.');
    const secret = auth.twoStep.start(actor.id);
    const label = encodeURIComponent(`Viewpoint:${getUser(db, actor.id)!.username}`);
    return { secret, link: `otpauth://totp/${label}?secret=${secret}&issuer=Viewpoint` };
  });

  app.post('/api/me/two-step/confirm', async (req) => {
    const actor = choosingTwoStep(req);
    const codes = auth.twoStep.confirm(actor.id, parse(z.object({ code: codeSchema }), req.body).code);
    auth.markVerified(actor);
    writeLog(db, actor, 'Turned on two-step sign-in');
    checkStreams();
    return { codes };
  });

  app.post('/api/me/two-step/codes', async (req) => {
    const actor = choosingTwoStep(req);
    auth.twoStep.check(actor, parse(z.object({ code: codeSchema }), req.body).code);
    writeLog(db, actor, 'Made new recovery codes');
    return { codes: auth.twoStep.newCodes(actor.id) };
  });

  app.post('/api/me/two-step/off', async (req) => {
    const actor = choosingTwoStep(req);
    const body = parse(z.object({ password: z.string().max(200), code: codeSchema }), req.body);
    await confirmPassword(actor, body.password);
    auth.twoStep.check(actor, body.code);
    auth.twoStep.remove(actor.id);
    writeLog(db, actor, 'Turned off two-step sign-in');
    checkStreams();
    return { ok: true };
  });

  /** Only an admin decides who must use it, or resets it for another admin. */
  const adminOnly = (actor: Actor) => {
    if (actor.roleId !== 'admin') throw new UserError(403, 'forbidden', 'Only an admin can do this.');
  };

  app.put('/api/two-step-policy', async (req) => {
    const actor = ready(req, 'users.manage');
    adminOnly(actor);
    const body = parse(z.object({ requiredFor: z.union([z.literal('all'), z.array(id).max(200)]) }), req.body);
    const roles = listRoles(db);
    const who = body.requiredFor === 'all' ? 'all' : roles.filter((r) => body.requiredFor.includes(r.id)).map((r) => r.id);
    auth.twoStep.setRequiredFor(who);
    const names = who === 'all' ? 'everyone' : roles.filter((r) => who.includes(r.id)).map((r) => r.name).join(', ') || 'nobody';
    writeLog(db, actor, `Two-step sign-in is now required for ${names}`);
    checkStreams();
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/users/:id/two-step', async (req) => {
    const actor = ready(req, 'users.manage');
    const target = findUser(req.params.id);
    checkReach(actor, target, null);
    if (target.role_id === 'admin') adminOnly(actor);
    if (target.id === actor.id) throw new UserError(409, 'self', 'Turn off your own two-step sign-in from your account menu.');
    auth.twoStep.remove(target.id);
    auth.endAllSessions(target.id);
    writeLog(db, actor, `Reset two-step sign-in for ${target.name}`);
    checkStreams();
    return { ok: true };
  });

  /** Public on purpose: a certificate isn't a secret, and phones fetch it before anyone signs in. */
  app.get('/api/certificate', async (_req, reply) => {
    if (!certificates) throw new UserError(404, 'not_found', 'There is nothing here.');
    return reply
      .header('Content-Type', 'application/x-x509-ca-cert')
      .header('Content-Disposition', 'attachment; filename="viewpoint.crt"')
      .send(certificates.ca);
  });

  // ---- A real name with a certificate every device trusts ----

  const certificateAdmin = (req: FastifyRequest) => {
    const actor = ready(req);
    adminOnly(actor);
    withPassword(actor);
    return actor;
  };
  const addressAdmin = (req: FastifyRequest) => {
    const actor = certificateAdmin(req);
    if (!trusted) throw new UserError(404, 'not_found', "This copy of Viewpoint doesn't look after its own certificates.");
    return { actor, trusted };
  };

  /** Null in the demo and behind a reverse proxy, where there is nothing to set up. */
  app.get('/api/trusted-address', async (req, reply) => {
    certificateAdmin(req);
    return reply.type('application/json').send(JSON.stringify(trusted?.view() ?? null));
  });

  app.post('/api/trusted-address', async (req) => {
    const { actor, trusted } = addressAdmin(req);
    const body = parse(
      z.object({ name: z.string().max(300), method: z.enum(['cloudflare', 'manual']), token: z.string().trim().max(300).optional() }),
      req.body,
    );
    const host = trusted.start(body.name, body.method, body.token);
    writeLog(db, actor, `Requested a trusted certificate for ${host}`);
    return trusted.view();
  });

  app.post('/api/trusted-address/check', async (req) => {
    const { trusted } = addressAdmin(req);
    await trusted.check(parse(z.object({ anyway: z.boolean().default(false) }), req.body).anyway);
    return trusted.view();
  });

  app.delete('/api/trusted-address', async (req) => {
    const { actor, trusted } = addressAdmin(req);
    const host = trusted.remove();
    if (host) writeLog(db, actor, `Removed the trusted address ${host}`);
    return trusted.view();
  });

  // ---- Live picture of every TV ----

  const streams = new Set<{ hash: string; raw: ServerResponse }>();
  const live = (actor: Actor): LiveState => ({ ...engine.snapshot(actor), audio: audio.view(actor), audioSimulated: audio.simulated, gamesOn: games.on });
  const push = (stream: { hash: string; raw: ServerResponse }) => {
    const actor = auth.actor(stream.hash, false);
    if (!actor || actor.mustChangePassword || actor.mustSetUpTwoStep) {
      stream.raw.end('event: signedout\ndata: {}\n\n');
      streams.delete(stream);
      return;
    }
    stream.raw.write(`data: ${JSON.stringify(live(actor))}\n\n`);
  };
  /** Sends everyone a fresh picture, and ends streams whose session is over. */
  const checkStreams = () => {
    for (const stream of streams) push(stream);
  };
  let queued: NodeJS.Timeout | null = null;
  const pushSoon = () => {
    queued ??= setTimeout(() => {
      queued = null;
      checkStreams();
    }, 30);
  };
  const stopListening = [engine.onChange(pushSoon), audio.onChange(pushSoon)];
  const heartbeat = setInterval(checkStreams, 15_000);

  app.get('/api/stream', (req, reply) => {
    const actor = ready(req);
    reply.hijack();
    const { raw } = reply;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const stream = { hash: actor.sessionHash, raw };
    streams.add(stream);
    raw.on('close', () => streams.delete(stream));
    push(stream);
  });

  app.addHook('preClose', async () => {
    monitor.close();
    clearInterval(heartbeat);
    if (queued) clearTimeout(queued);
    for (const stop of stopListening) stop();
    for (const { raw } of streams) raw.end();
  });

  app.get('/api/state', async (req) => live(ready(req)));

  audioRoutes(app, { db, audio, ready, parse });

  gameRoutes(app, { db, games, ready, parse, changed: pushSoon });

  // ---- Changing TVs ----

  app.post('/api/apply', async (req) => {
    const actor = ready(req);
    const body = parse(
      z.object({ changes: z.array(changeSchema).min(1).max(100), confirmAudio: z.boolean().default(false) }),
      req.body,
    );
    return engine.apply(actor, body.changes, body.confirmAudio);
  });

  const confirmSchema = z.object({ confirmAudio: z.boolean().default(false) });

  app.post<{ Params: { id: string } }>('/api/undo/:id', async (req) => {
    const actor = ready(req);
    return presets.undo(actor, req.params.id, parse(confirmSchema, req.body).confirmAudio);
  });

  // ---- Presets ----

  app.post<{ Params: { id: string } }>('/api/presets/:id/apply', async (req) => {
    const actor = ready(req, 'presets.use');
    return presets.use(actor, req.params.id, parse(confirmSchema, req.body).confirmAudio);
  });

  const presetSchema = z.object({
    name,
    screenIds: z.array(id).max(200),
    sound: z.array(z.object({ zoneId: id, volume: z.number().int().min(0).max(100).nullable(), muted: z.boolean() })).max(100),
  });
  const checkPreset = (items: PresetItem[], sound: PresetSound[]) => {
    if (!items.length && !sound.length) throw new UserError(400, 'invalid', 'Pick at least one TV or set of speakers.');
    const zones = new Set(audio.rows().map((r) => r.id));
    if (sound.some((s) => !zones.has(s.zoneId))) throw new UserError(400, 'invalid', 'Some of those speakers no longer exist.');
  };
  /** A schedule acts on the whole building, so changing its preset takes the same access as changing the schedule. */
  const checkScheduled = (actor: Actor, preset: Preset) => {
    if (schedules.using(preset.id).length && !schedules.mayEdit(actor)) {
      throw new UserError(403, 'forbidden', 'A schedule uses this preset, so only someone who can set schedules can change it.');
    }
  };

  app.post('/api/presets', async (req) => {
    const actor = ready(req, 'presets.edit');
    const body = parse(presetSchema.partial({ sound: true }), req.body);
    const items = engine.capturePreset(body.screenIds);
    const sound = body.sound ?? [];
    checkPreset(items, sound);
    const presetId = newId('p');
    const { next } = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS next FROM presets').get() as { next: number };
    db.prepare('INSERT INTO presets (id, name, items, sort, sound) VALUES (?, ?, ?, ?, ?)').run(
      presetId,
      body.name,
      JSON.stringify(items),
      next,
      JSON.stringify(sound),
    );
    writeLog(db, actor, `Created preset ${body.name}`);
    engine.changed();
    return { id: presetId };
  });

  app.patch<{ Params: { id: string } }>('/api/presets/:id', async (req) => {
    const actor = ready(req, 'presets.edit');
    const body = parse(presetSchema.partial(), req.body);
    const preset = engine.presets().find((p) => p.id === req.params.id);
    if (!preset) throw new UserError(404, 'not_found', 'That preset no longer exists.');
    const items = body.screenIds ? engine.capturePreset(body.screenIds) : preset.items;
    // Speakers removed since don't get in the way of other edits.
    const zones = new Set(audio.rows().map((r) => r.id));
    const sound = body.sound ?? preset.sound.filter((s) => zones.has(s.zoneId));
    if (body.screenIds || body.sound) {
      checkScheduled(actor, preset);
      checkPreset(items, sound);
    }
    db.prepare('UPDATE presets SET name = ?, items = ?, sound = ? WHERE id = ?').run(
      body.name ?? preset.name,
      JSON.stringify(items),
      JSON.stringify(sound),
      preset.id,
    );
    writeLog(db, actor, `Updated preset ${body.name ?? preset.name}`);
    engine.changed();
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/presets/:id', async (req) => {
    const actor = ready(req, 'presets.edit');
    const preset = engine.presets().find((p) => p.id === req.params.id);
    if (!preset) throw new UserError(404, 'not_found', 'That preset no longer exists.');
    const [used] = schedules.using(preset.id);
    if (used) throw new UserError(409, 'in_use', `The schedule ${used} uses this preset. Change or delete that schedule first.`);
    db.prepare('DELETE FROM presets WHERE id = ?').run(preset.id);
    writeLog(db, actor, `Deleted preset ${preset.name}`);
    engine.changed();
    return { ok: true };
  });

  scheduleRoutes(app, { db, engine, schedules, ready, parse });

  // ---- Activity log ----

  app.get<{ Querystring: { before?: string } }>('/api/log', async (req): Promise<LogRow[]> => {
    ready(req, 'log.view');
    const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
    const rows = db
      .prepare('SELECT id, at, who, what, ok FROM log WHERE id < ? ORDER BY id DESC LIMIT 100')
      .all(before) as unknown as (Omit<LogRow, 'ok'> & { ok: number })[];
    return rows.map((r) => ({ ...r, ok: r.ok === 1 }));
  });

  // ---- People and roles ----

  /** Stops people from handing out, or taking over, more access than they have. */
  function checkReach(actor: Actor, target: UserRecord | null, next: { roleId: string; areaIds: string[]; grants: Permission[]; denies: Permission[] } | null) {
    if (actor.permissions.includes('roles.manage')) return;
    if (target && getRole(db, target.role_id).rank >= actor.rank) {
      throw new UserError(403, 'forbidden', 'You can only manage people in roles below yours.');
    }
    // Someone limited to certain rooms can't manage, or create, anyone who reaches further.
    const beyond = (roleId: string, areaIds: string[]) => {
      if (actor.areaIds === null) return false;
      const rooms = (db.prepare('SELECT id FROM areas').all() as { id: string }[]).map((a) => a.id);
      return !getRole(db, roleId).areaScoped || areaIds.some((a) => rooms.includes(a) && !actor.areaIds!.includes(a));
    };
    if ((target && beyond(target.role_id, JSON.parse(target.area_ids) as string[])) || (next && beyond(next.roleId, next.areaIds))) {
      throw new UserError(403, 'forbidden', 'You can only manage people who are limited to your own rooms.');
    }
    if (!next) return;
    const role = getRole(db, next.roleId);
    if (role.rank >= actor.rank) throw new UserError(403, 'forbidden', 'You can only assign roles below yours.');
    const extra = new Set([...role.permissions, ...next.grants]);
    for (const p of next.denies) extra.delete(p);
    if ([...extra].some((p) => !actor.permissions.includes(p))) {
      throw new UserError(403, 'forbidden', "You can't give someone access you don't have.");
    }
  }

  function keepAnAdmin(target: UserRecord, stays: boolean) {
    if (target.role_id !== 'admin' || stays || !target.active) return;
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role_id = 'admin' AND active = 1").get() as { n: number };
    if (n <= 1) throw new UserError(409, 'last_admin', 'Viewpoint needs at least one admin. Make someone else an admin first.');
  }

  const findUser = (userId: string) => {
    const user = getUser(db, userId);
    if (!user) throw new UserError(404, 'not_found', 'That person no longer exists.');
    return user;
  };

  app.get('/api/users', async (req) => {
    ready(req, 'users.manage');
    const rows = db.prepare('SELECT * FROM users ORDER BY active DESC, name').all() as unknown as UserRecord[];
    const users: UserRow[] = rows.map((u) => ({
      id: u.id,
      name: u.name,
      username: u.username,
      roleId: u.role_id,
      areaIds: JSON.parse(u.area_ids) as string[],
      grants: JSON.parse(u.grants) as Permission[],
      denies: JSON.parse(u.denies) as Permission[],
      active: u.active === 1,
      hasPin: u.pin_hash !== null,
      twoStep: auth.twoStep.isOn(u.id),
    }));
    return { users, roles: listRoles(db), twoStepFor: auth.twoStep.requiredFor() };
  });

  app.post('/api/users', async (req) => {
    const actor = ready(req, 'users.manage');
    const body = parse(userSchema.extend({ password, pin: pin.optional() }), req.body);
    checkReach(actor, null, body);
    getRole(db, body.roleId);
    const userId = await auth.createUser({ ...body, mustChange: true });
    writeLog(db, actor, `Added ${body.name} as ${getRole(db, body.roleId).name}`);
    return { id: userId };
  });

  app.patch<{ Params: { id: string } }>('/api/users/:id', async (req) => {
    const actor = ready(req, 'users.manage');
    const body = parse(
      userSchema.partial().extend({ active: z.boolean().optional(), password: password.optional(), pin: pin.nullable().optional() }),
      req.body,
    );
    const passwordHash = body.password ? await hashSecret(body.password) : null;
    const pinHash = body.pin ? await hashSecret(body.pin) : null;
    const target = findUser(req.params.id);
    const next = {
      roleId: body.roleId ?? target.role_id,
      areaIds: body.areaIds ?? (JSON.parse(target.area_ids) as string[]),
      grants: body.grants ?? (JSON.parse(target.grants) as Permission[]),
      denies: body.denies ?? (JSON.parse(target.denies) as Permission[]),
    };
    checkReach(actor, target, next);
    const role = getRole(db, next.roleId);
    if (target.id === actor.id && (body.active === false || next.roleId !== target.role_id)) {
      throw new UserError(409, 'self', "You can't turn off your own account or change your own role.");
    }
    const active = body.active ?? target.active === 1;
    keepAnAdmin(target, active && next.roleId === 'admin');
    if (body.username && db.prepare('SELECT 1 FROM users WHERE username = ? AND id <> ?').get(body.username, target.id)) {
      throw new UserError(409, 'taken', 'That username is already in use.');
    }
    tx(db, () => {
      db.prepare('UPDATE users SET name = ?, username = ?, role_id = ?, area_ids = ?, grants = ?, denies = ?, active = ? WHERE id = ?').run(
        body.name ?? target.name,
        body.username ?? target.username,
        role.id,
        body.areaIds ? JSON.stringify(body.areaIds) : target.area_ids,
        JSON.stringify(next.grants),
        JSON.stringify(next.denies),
        active ? 1 : 0,
        target.id,
      );
      if (passwordHash) {
        db.prepare('UPDATE users SET password_hash = ?, must_change = 1 WHERE id = ?').run(passwordHash, target.id);
      }
      if (body.pin !== undefined) {
        db.prepare('UPDATE users SET pin_hash = ?, pin_fails = 0, pin_locked_until = 0 WHERE id = ?').run(pinHash, target.id);
      }
      if (!active || passwordHash) auth.endAllSessions(target.id, target.id === actor.id ? actor.sessionHash : '');
    });
    const what = body.active === false ? 'Turned off the account of' : body.active ? 'Turned on the account of' : 'Updated';
    writeLog(db, actor, `${what} ${body.name ?? target.name}`);
    checkStreams();
    return { ok: true };
  });

  const roleSchema = z.object({
    name,
    rank: z.number().int().min(1).max(99),
    permissions: z.array(permission),
    areaScoped: z.boolean(),
  });
  const roleNameFree = (roleName: string, except: string) => {
    if (db.prepare('SELECT 1 FROM roles WHERE name = ? AND id <> ?').get(roleName, except)) {
      throw new UserError(409, 'taken', 'There is already a role with that name.');
    }
  };

  app.post('/api/roles', async (req) => {
    const actor = ready(req, 'roles.manage');
    const body = parse(roleSchema, req.body);
    roleNameFree(body.name, '');
    const roleId = newId('r');
    db.prepare('INSERT INTO roles VALUES (?, ?, ?, ?, ?, 0)').run(
      roleId,
      body.name,
      body.rank,
      JSON.stringify(body.permissions),
      body.areaScoped ? 1 : 0,
    );
    writeLog(db, actor, `Created role ${body.name}`);
    return { id: roleId };
  });

  app.put<{ Params: { id: string } }>('/api/roles/:id', async (req) => {
    const actor = ready(req, 'roles.manage');
    const body = parse(roleSchema, req.body);
    if (req.params.id === 'admin') throw new UserError(409, 'fixed', 'The Admin role always has full access.');
    getRole(db, req.params.id);
    roleNameFree(body.name, req.params.id);
    db.prepare('UPDATE roles SET name = ?, rank = ?, permissions = ?, area_scoped = ? WHERE id = ?').run(
      body.name,
      body.rank,
      JSON.stringify(body.permissions),
      body.areaScoped ? 1 : 0,
      req.params.id,
    );
    writeLog(db, actor, `Updated role ${body.name}`);
    checkStreams();
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/roles/:id', async (req) => {
    const actor = ready(req, 'roles.manage');
    const role = getRole(db, req.params.id);
    if (role.id === 'admin') throw new UserError(409, 'fixed', 'The Admin role always stays.');
    if (db.prepare('SELECT 1 FROM users WHERE role_id = ?').get(role.id)) {
      throw new UserError(409, 'in_use', 'Move the people in this role to another one first.');
    }
    db.prepare('DELETE FROM roles WHERE id = ?').run(role.id);
    writeLog(db, actor, `Deleted role ${role.name}`);
    return { ok: true };
  });

  // ---- Shared tablets ----

  app.get('/api/tablets', async (req): Promise<{ tablets: TabletRow[]; thisOne: string | null }> => {
    ready(req, 'layout.edit');
    return {
      tablets: db.prepare('SELECT id, name, created_at AS createdAt FROM tablets ORDER BY name').all() as unknown as TabletRow[],
      thisOne: tabletOf(req)?.id ?? null,
    };
  });

  app.post('/api/tablets', async (req, reply) => {
    const actor = ready(req, 'layout.edit');
    insideOnly(req);
    const body = parse(z.object({ name }), req.body);
    if (tabletOf(req)) throw new UserError(409, 'done', 'This device is already approved.');
    const token = newToken();
    db.prepare('INSERT INTO tablets VALUES (?, ?, ?, ?)').run(newId('t'), hashToken(token), body.name, Date.now());
    reply.setCookie(TABLET, token, { ...cookies, maxAge: 365 * 24 * 3600 });
    writeLog(db, actor, `Approved tablet ${body.name}`);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/tablets/:id', async (req) => {
    const actor = ready(req, 'layout.edit');
    const row = db.prepare('SELECT name FROM tablets WHERE id = ?').get(req.params.id) as { name: string } | undefined;
    if (!row) throw new UserError(404, 'not_found', 'That tablet was already removed.');
    db.prepare('DELETE FROM tablets WHERE id = ?').run(req.params.id);
    writeLog(db, actor, `Removed tablet ${row.name}`);
    checkStreams();
    return { ok: true };
  });

  // ---- Floor plan and devices ----

  /** The first open spot in a room, so a new TV doesn't land on top of another one. */
  const openSpot = (areaId: string, kind: ScreenKind) => {
    const room = db.prepare('SELECT x, y, w, h FROM areas WHERE id = ?').get(areaId) as { x: number; y: number; w: number; h: number };
    const others = db.prepare('SELECT x, y, kind FROM screens').all() as { x: number; y: number; kind: ScreenKind }[];
    const size = tileSize(kind, engine.channels);
    for (let y = room.y + 5; y + size.h <= room.y + room.h; y += 1) {
      for (let x = room.x + 2; x + size.w <= room.x + room.w; x += 1) {
        const hit = others.some((o) => {
          const s = tileSize(o.kind, engine.channels);
          return x < o.x + s.w + 1 && o.x < x + size.w + 1 && y < o.y + s.h + 1 && o.y < y + size.h + 1;
        });
        if (!hit) return { x, y };
      }
    }
    return { x: Math.min(room.x, PLAN.w - size.w), y: Math.min(room.y, PLAN.h - size.h) };
  };
  const needArea = (areaId: string) => {
    if (!db.prepare('SELECT 1 FROM areas WHERE id = ?').get(areaId)) {
      throw new UserError(400, 'invalid', 'Pick an area for this TV.');
    }
  };

  /**
   * The picture of the floor plan. Its details are kept apart from the picture itself, so that
   * sending everyone a fresh view of the TVs never has to read it.
   */
  const savePicture = (picture: { shown: boolean; data?: string | undefined } | null) => {
    if (!picture) {
      db.exec("DELETE FROM settings WHERE key IN ('planPicture', 'planPictureData')");
      return;
    }
    const old = JSON.parse(getSetting(db, 'planPicture') ?? 'null') as PlanPicture | null;
    if (!picture.data && !old) throw new UserError(409, 'stale', 'Someone else removed the floor plan picture. Add it again.');
    if (picture.data) setSetting(db, 'planPictureData', picture.data);
    setSetting(db, 'planPicture', JSON.stringify({ id: picture.data ? newId('pic') : old!.id, shown: picture.shown }));
  };

  app.get<{ Params: { id: string } }>('/api/plan-picture/:id', async (req, reply) => {
    const data = engine.pictureFor(ready(req))?.id === req.params.id ? getSetting(db, 'planPictureData') : null;
    if (!data) throw new UserError(404, 'not_found', 'That picture is no longer there.');
    return reply.header('Content-Type', 'image/jpeg').send(Buffer.from(data, 'base64'));
  });

  /** Parts of the made-up bar that older versions put in new installs, for whoever wants them gone. */
  app.get('/api/layout/sample', async (req): Promise<SampleLeft> => {
    ready(req, 'layout.edit');
    if (engine.sim) return { tvs: [], presets: [] };
    const { screens, presets } = sampleLeft(db);
    return { tvs: screens.map((s) => s.name), presets: presets.map((p) => p.name) };
  });

  app.delete('/api/layout/sample', async (req) => {
    const actor = ready(req, 'layout.edit');
    if (engine.sim) throw new UserError(409, 'demo', 'The demo needs its made-up bar.');
    removeSample(db);
    writeLog(db, actor, 'Removed the sample bar');
    engine.reload();
    return { ok: true };
  });

  /** Throws away the whole floor plan so a new one can be drawn. People and roles stay. */
  app.post('/api/layout/clear', async (req) => {
    const actor = ready(req, 'layout.edit');
    tx(db, () => {
      db.exec('DELETE FROM presets; DELETE FROM fixtures; DELETE FROM screens; DELETE FROM areas;');
      savePicture(null);
      firstRoom(db);
    });
    writeLog(db, actor, 'Cleared the floor plan and all TVs');
    engine.reload();
    return { ok: true };
  });

  app.put('/api/layout', { bodyLimit: MAX_PICTURE + 256 * 1024 }, async (req) => {
    const actor = ready(req, 'layout.edit');
    const body = parse(
      z.object({
        areas: z
          .array(z.object({ id, name, x: coord, y: coord, w: z.number().min(8).max(PLAN.w), h: z.number().min(8).max(PLAN.h) }))
          .min(1, 'Keep at least one area.')
          .max(50),
        screens: z.array(z.object({ id, areaId: id, x: coord, y: coord })).max(200),
        /** TVs to take away, along with their inputs and connections. One that's already gone is fine. */
        removedScreens: z.array(id).max(200).default([]),
        /** Left out: the drawing stays as it is. */
        fixtures: z
          .array(
            z.object({
              id,
              kind: z.enum(Object.keys(FIXTURES) as [FixtureKind, ...FixtureKind[]]),
              label: z.string().trim().max(40, 'Keep labels under 40 characters.'),
              x: coord, y: coord, w: z.number().min(1).max(PLAN.w), h: z.number().min(1).max(PLAN.h),
            }),
          )
          .max(300)
          .optional(),
        /** Left out: the picture stays as it is. Null removes it. Without `data`, only `shown` changes. */
        picture: z
          .object({
            shown: z.boolean(),
            data: z
              .base64('That picture could not be read.')
              .max(MAX_PICTURE, 'That picture is too big.')
              .startsWith('/9j/', 'The picture has to be a JPEG.')
              .optional(),
          })
          .nullable()
          .optional(),
      }),
      req.body,
    );
    const areaIds = new Set(body.areas.map((a) => a.id));
    if (body.screens.some((s) => !areaIds.has(s.areaId))) {
      throw new UserError(400, 'invalid', 'Every TV needs to be in an area.');
    }
    const removed: string[] = [];
    tx(db, () => {
      for (const screenId of body.removedScreens) {
        const row = db.prepare('DELETE FROM screens WHERE id = ? RETURNING name').get(screenId) as { name: string } | undefined;
        if (row) removed.push(row.name);
      }
      const upsert = db.prepare(
        `INSERT INTO areas VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, x = excluded.x, y = excluded.y, w = excluded.w, h = excluded.h`,
      );
      for (const a of body.areas) upsert.run(a.id, a.name, a.x, a.y, a.w, a.h);
      const move = db.prepare('UPDATE screens SET area_id = ?, x = ?, y = ? WHERE id = ?');
      for (const s of body.screens) move.run(s.areaId, s.x, s.y, s.id);
      if (body.fixtures) {
        db.exec('DELETE FROM fixtures');
        const draw = db.prepare('INSERT INTO fixtures VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
        body.fixtures.forEach((f, i) => draw.run(f.id, f.kind, f.label, f.x, f.y, f.w, f.h, i));
      }
      if (body.picture !== undefined) savePicture(body.picture);
      for (const row of db.prepare('SELECT id, name FROM areas').all() as { id: string; name: string }[]) {
        if (areaIds.has(row.id)) continue;
        if (db.prepare('SELECT 1 FROM screens WHERE area_id = ?').get(row.id)) {
          throw new UserError(409, 'in_use', `Move the TVs out of ${row.name} before removing it.`);
        }
        db.prepare('DELETE FROM areas WHERE id = ?').run(row.id);
      }
    });
    for (const gone of removed) writeLog(db, actor, `Removed ${gone}`);
    writeLog(db, actor, 'Edited the floor plan');
    engine.reload();
    return { ok: true };
  });

  function saveScreen(screenId: string, body: z.infer<typeof screenSchema>, isNew: boolean) {
    needArea(body.areaId);
    if (body.kind === 'single' && body.tvs.length !== 1) throw new UserError(400, 'invalid', 'A single screen has one TV.');
    if (new Set(body.boxes.map((b) => b.input)).size !== body.boxes.length) {
      throw new UserError(400, 'invalid', 'Two boxes are on the same input.');
    }
    tx(db, () => {
      if (isNew) {
        const spot = openSpot(body.areaId, body.kind);
        db.prepare('INSERT INTO screens VALUES (?, ?, ?, ?, ?, ?, ?)').run(screenId, body.name, body.areaId, spot.x, spot.y, body.kind, body.houseAudio ? 1 : 0);
      } else {
        db.prepare('UPDATE screens SET name = ?, area_id = ?, kind = ?, house_audio = ? WHERE id = ?').run(
          body.name, body.areaId, body.kind, body.houseAudio ? 1 : 0, screenId,
        );
      }
      for (const [table, rows] of [['tvs', body.tvs], ['boxes', body.boxes]] as const) {
        const known = (db.prepare(`SELECT id FROM ${table} WHERE screen_id = ?`).all(screenId) as { id: string }[]).map((r) => r.id);
        if (rows.some((r) => r.id && !known.includes(r.id))) throw new UserError(409, 'stale', 'This TV changed. Reopen it and try again.');
        const keep = new Set(rows.map((r) => r.id));
        for (const old of known) if (!keep.has(old)) db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(old);
      }
      body.tvs.forEach((t, i) => {
        if (t.id) db.prepare('UPDATE tvs SET name = ?, brand = ?, control = ?, sort = ? WHERE id = ?').run(t.name, t.brand, t.control, i, t.id);
        else db.prepare('INSERT INTO tvs (id, screen_id, name, brand, control, sort) VALUES (?, ?, ?, ?, ?, ?)').run(newId('tv'), screenId, t.name, t.brand, t.control, i);
      });
      body.boxes.forEach((b, i) => {
        if (b.id) db.prepare('UPDATE boxes SET kind = ?, input = ?, control = ?, sort = ? WHERE id = ?').run(b.kind, b.input, b.control, i, b.id);
        else db.prepare('INSERT INTO boxes (id, screen_id, kind, input, control, sort) VALUES (?, ?, ?, ?, ?, ?)').run(newId('box'), screenId, b.kind, b.input, b.control, i);
      });
    });
  }

  app.post('/api/screens', async (req) => {
    const actor = ready(req, 'layout.edit');
    const body = parse(screenSchema, req.body);
    const screenId = newId('s');
    saveScreen(screenId, body, true);
    writeLog(db, actor, `Added ${body.name}`);
    engine.reload();
    return { id: screenId };
  });

  app.put<{ Params: { id: string } }>('/api/screens/:id', async (req) => {
    const actor = ready(req, 'layout.edit');
    const body = parse(screenSchema, req.body);
    if (!db.prepare('SELECT 1 FROM screens WHERE id = ?').get(req.params.id)) {
      throw new UserError(404, 'not_found', 'That TV no longer exists.');
    }
    saveScreen(req.params.id, body, false);
    writeLog(db, actor, `Edited ${body.name}`);
    engine.reload();
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/screens/:id', async (req) => {
    const actor = ready(req, 'layout.edit');
    const row = db.prepare('SELECT name FROM screens WHERE id = ?').get(req.params.id) as { name: string } | undefined;
    if (!row) throw new UserError(404, 'not_found', 'That TV no longer exists.');
    db.prepare('DELETE FROM screens WHERE id = ?').run(req.params.id);
    writeLog(db, actor, `Removed ${row.name}`);
    engine.reload();
    return { ok: true };
  });

  // ---- Connecting real TVs ----

  app.get('/api/tv-links', async (req): Promise<TvLinkRow[]> => {
    ready(req, 'layout.edit');
    const rows = db.prepare('SELECT tv_id, protocol, host, macs, model FROM tv_links').all() as {
      tv_id: string; protocol: LinkProtocol; host: string; macs: string; model: string;
    }[];
    const ir = db.prepare('SELECT tv_id, codes, host, output FROM ir_links').all() as {
      tv_id: string; codes: IrCodes; host: string; output: number;
    }[];
    return [
      ...rows.map((r) => ({ tvId: r.tv_id, protocol: r.protocol, host: r.host, output: null, codes: null, model: r.model, canWake: r.macs !== '[]' })),
      ...ir.map((r) => ({ tvId: r.tv_id, protocol: 'ir' as const, host: r.host, output: r.output, codes: r.codes, model: `${IR_CODES[r.codes]} by infrared`, canWake: true })),
    ];
  });

  const localHost = (what: string) => z.string().trim().refine(isLocalAddress, `Enter the ${what}'s address on your network, such as 192.168.1.50.`);
  const needNetwork = () => {
    if (!engine.network) throw new UserError(409, 'demo', 'The demo only has made-up TVs. Install Viewpoint to connect real ones.');
    return engine.network;
  };
  const needTv = (tvId: string) => {
    const tv = db.prepare('SELECT screens.name FROM tvs JOIN screens ON screens.id = tvs.screen_id WHERE tvs.id = ?').get(tvId) as { name: string } | undefined;
    if (!tv) throw new UserError(404, 'not_found', 'That TV no longer exists.');
    return tv;
  };

  /** Looks for real TVs, so nobody has to type an address. Takes a few seconds. */
  app.post('/api/tv-links/search', async (req): Promise<NearbyTv[]> => {
    ready(req, 'layout.edit');
    const network = needNetwork();
    const linked = db.prepare('SELECT host FROM tv_links').all() as { host: string }[];
    return network.find(new Set(linked.map((l) => l.host)));
  });

  /** Can take two minutes with an LG TV, while it waits for someone to allow it on the screen. */
  app.post<{ Params: { id: string } }>('/api/tvs/:id/link', async (req) => {
    ready(req, 'layout.edit');
    const { protocol, host, code } = parse(
      z.object({
        protocol: z.enum(Object.keys(LINK_PROTOCOLS) as [LinkProtocol, ...LinkProtocol[]]),
        host: localHost('TV'),
        code: z.string().trim().max(64).default(''),
      }),
      req.body,
    );
    const network = needNetwork();
    if (protocol === 'sony' && !/^[\x21-\x7e]+$/.test(code)) throw new UserError(400, 'invalid', 'Enter the Pre-Shared Key you set on the TV.');
    if (protocol === 'samsung' && !/^(\d{4,8})?$/.test(code)) throw new UserError(400, 'invalid', 'The PIN is 4 to 8 digits. Leave it empty if the display has none.');
    const check = () => {
      const tv = needTv(req.params.id);
      if (db.prepare('SELECT 1 FROM tv_links WHERE host = ? AND tv_id <> ?').get(host, req.params.id)) {
        throw new UserError(409, 'taken', 'Another TV is already connected at that address.');
      }
      return tv;
    };
    check();
    let paired: Paired;
    try {
      paired = await network.pair(protocol, host, code);
    } catch (err) {
      if (err instanceof DeviceProblem) throw new UserError(409, 'tv_problem', `The TV ${err.message}.`);
      if (err instanceof NoAnswer) {
        throw new UserError(409, 'no_answer', `Nothing answered as ${LINK_PROTOCOLS[protocol]} at ${host}. Check that the TV is on, the address is right and network control is turned on in its settings.`);
      }
      throw err;
    }
    // Minutes may have passed, so check again that this is still allowed and still makes sense.
    const actor = ready(req, 'layout.edit');
    const tv = check();
    tx(db, () => {
      db.prepare(
        `INSERT INTO tv_links VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(tv_id) DO UPDATE SET protocol = excluded.protocol, host = excluded.host, secret = excluded.secret, macs = excluded.macs, model = excluded.model`,
      ).run(req.params.id, protocol, host, engine.sealTvSecret(req.params.id, paired.secret), JSON.stringify(paired.macs), paired.model.slice(0, 80));
      db.prepare('DELETE FROM ir_links WHERE tv_id = ?').run(req.params.id);
      db.prepare("UPDATE tvs SET control = 'network' WHERE id = ?").run(req.params.id);
    });
    writeLog(db, actor, `Connected a real TV to ${tv.name}`);
    engine.reload();
    await engine.poll();
    return { model: paired.model, canWake: paired.macs.length > 0 };
  });

  app.post<{ Params: { id: string } }>('/api/tvs/:id/infrared', async (req) => {
    ready(req, 'layout.edit');
    const { codes, host, output, on } = parse(
      z.object({
        codes: z.enum(Object.keys(IR_CODES) as [IrCodes, ...IrCodes[]]),
        host: localHost('infrared sender'),
        output: z.number().int().min(1).max(3),
        /** Infrared can't ask the TV, so a person says whether it's on. */
        on: z.boolean(),
      }),
      req.body,
    );
    const network = needNetwork();
    const check = () => {
      const tv = needTv(req.params.id);
      if (db.prepare('SELECT 1 FROM ir_links WHERE host = ? AND output = ? AND tv_id <> ?').get(host, output, req.params.id)) {
        throw new UserError(409, 'taken', 'Another TV already uses that output.');
      }
      return tv;
    };
    check();
    try {
      await network.checkGateway(host);
    } catch (err) {
      if (err instanceof DeviceProblem) throw new UserError(409, 'no_answer', `The infrared sender at ${host} ${err.message}. Check its power, address and cable.`);
      throw err;
    }
    const actor = ready(req, 'layout.edit');
    const tv = check();
    tx(db, () => {
      db.prepare('DELETE FROM tv_links WHERE tv_id = ?').run(req.params.id);
      db.prepare(
        `INSERT INTO ir_links VALUES (?, ?, ?, ?)
         ON CONFLICT(tv_id) DO UPDATE SET codes = excluded.codes, host = excluded.host, output = excluded.output`,
      ).run(req.params.id, codes, host, output);
      // Nobody knows the input until Viewpoint has picked one.
      db.prepare("UPDATE tvs SET control = 'ir', power = ?, input = 0 WHERE id = ?").run(on ? 1 : 0, req.params.id);
    });
    writeLog(db, actor, `Connected a real TV to ${tv.name} by infrared`);
    engine.reload();
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/tvs/:id/link', async (req) => {
    const actor = ready(req, 'layout.edit');
    const removed = ['tv_links', 'ir_links'].map((table) => db.prepare(`DELETE FROM ${table} WHERE tv_id = ?`).run(req.params.id).changes);
    if (!removed.some(Boolean)) throw new UserError(404, 'not_found', "That TV isn't connected.");
    writeLog(db, actor, 'Disconnected a real TV');
    engine.reload();
    return { ok: true };
  });

  // ---- Server console: admins only, on a computer ----

  consoleRoutes(app, {
    monitor,
    log: serverLog,
    guard: (req) => {
      const actor = ready(req);
      adminOnly(actor);
      withPassword(actor);
    },
    openScreens: () => streams.size,
    confirmed: async (req, what) => {
      const actor = ready(req);
      await confirmPassword(actor, parse(z.object({ password: z.string().max(200) }), req.body).password);
      writeLog(db, actor, what);
      return actor.name;
    },
  });

  // ---- Trouble on purpose, for tests: exists only where every device is pretend ----

  const { sim } = engine;
  if (sim) {
    app.post<{ Params: { id: string } }>('/api/simulate/:id', async (req) => {
      ready(req, 'layout.edit');
      const { action } = parse(z.object({ action: z.enum(['offline', 'online', 'remote-power']) }), req.body);
      if (action === 'remote-power') sim.pressRemotePower(req.params.id);
      else sim.setOffline(req.params.id, action === 'offline');
      await engine.poll();
      return { ok: true };
    });
  }

  // ---- The web app itself ----

  if (options.webRoot && existsSync(options.webRoot)) {
    await app.register(fastifyStatic, { root: options.webRoot });
    app.get('/console', (req, reply) => (isPhone(req) ? reply.redirect('/') : reply.sendFile('console.html')));
  }
  app.setNotFoundHandler((_req, reply) =>
    reply.status(404).send({ code: 'not_found', message: 'There is nothing here.' }),
  );

  return { app, auth, setupCode, schedules };
}
