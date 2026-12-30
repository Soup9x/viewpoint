import type { FastifyInstance, FastifyRequest } from 'fastify';
import { isIPv4 } from 'node:net';
import { z } from 'zod';
import { AUDIO_LABEL, type AudioKind, type Permission } from '../../shared/types.ts';
import type { Actor } from '../auth.ts';
import { newId, writeLog, type Db } from '../db.ts';
import { UserError } from '../errors.ts';
import type { AudioEngine } from './engine.ts';

interface Options {
  db: Db;
  audio: AudioEngine;
  ready: (req: FastifyRequest, permission?: Permission) => Actor;
  parse: <T extends z.ZodType>(schema: T, body: unknown) => z.infer<T>;
}

/** Speakers are on the building's own network, so nothing else can be entered. */
function localAddress(kind: AudioKind, address: string): boolean {
  const [host = '', port, ...rest] = address.split(':');
  if (rest.length || !isIPv4(host)) return false;
  // Multi-zone BluOS players use one port per zone.
  if (port !== undefined && !(kind === 'bluos' && /^110[0-3]\d$/.test(port))) return false;
  const [a, b] = host.split('.').map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

const kind = z.enum(Object.keys(AUDIO_LABEL) as [AudioKind, ...AudioKind[]]);
const address = z.string().trim().max(21);
const zoneSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name.').max(40, 'Keep the name under 40 characters.'),
  kind,
  areaId: z.string().max(64).nullable(),
  address,
  ref: z.string().max(128),
});
const changeSchema = z.object({
  volume: z.number().int().min(0).max(100).optional(),
  muted: z.boolean().optional(),
  playing: z.boolean().optional(),
});
const sonosSchema = z.object({
  clientId: z.string().trim().min(1, 'Enter the key from Sonos.').max(200),
  secret: z.string().trim().min(1, 'Enter the secret from Sonos.').max(200),
  redirectUri: z.url({ protocol: /^https$/, error: 'The redirect address starts with https://' }).max(500),
});

export function audioRoutes(app: FastifyInstance, { db, audio, ready, parse }: Options) {
  const checkAddress = (body: { kind: AudioKind; address: string }) => {
    if (body.kind === 'sonos') return;
    if (!localAddress(body.kind, body.address)) {
      throw new UserError(400, 'invalid', 'Enter the speaker’s address on your network, such as 192.168.1.50.');
    }
  };
  const zoneName = (id: string) => {
    const row = audio.rows().find((r) => r.id === id);
    if (!row) throw new UserError(404, 'not_found', 'Those speakers no longer exist.');
    return row.name;
  };
  const parseZone = (body: unknown) => {
    const zone = parse(zoneSchema, body);
    checkAddress(zone);
    if (zone.kind !== 'bluos' && !zone.ref) throw new UserError(400, 'invalid', 'Find the speakers, then pick one.');
    if (zone.areaId && !db.prepare('SELECT 1 FROM areas WHERE id = ?').get(zone.areaId)) {
      throw new UserError(400, 'invalid', 'That room no longer exists.');
    }
    return zone.kind === 'sonos' ? { ...zone, address: '' } : zone;
  };

  app.post<{ Params: { id: string } }>('/api/audio/zones/:id/set', async (req) => {
    audio.change(ready(req, 'audio.control'), req.params.id, parse(changeSchema, req.body));
    return { ok: true };
  });

  app.get('/api/audio/zones', async (req) => {
    ready(req, 'layout.edit');
    return audio.rows();
  });

  app.post('/api/audio/find', async (req) => {
    ready(req, 'layout.edit');
    const body = parse(z.object({ kind, address }), req.body);
    checkAddress(body);
    return audio.find(body.kind, body.address);
  });

  app.post('/api/audio/zones', async (req) => {
    const actor = ready(req, 'layout.edit');
    const body = parseZone(req.body);
    const id = newId('au');
    db.prepare(
      'INSERT INTO audio_zones (id, name, kind, area_id, address, ref, sort) VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM audio_zones))',
    ).run(id, body.name, body.kind, body.areaId, body.address, body.ref);
    writeLog(db, actor, `Added speakers ${body.name}`);
    audio.reload();
    void audio.poll();
    return { id };
  });

  app.put<{ Params: { id: string } }>('/api/audio/zones/:id', async (req) => {
    const actor = ready(req, 'layout.edit');
    zoneName(req.params.id);
    const body = parseZone(req.body);
    db.prepare('UPDATE audio_zones SET name = ?, kind = ?, area_id = ?, address = ?, ref = ? WHERE id = ?').run(
      body.name, body.kind, body.areaId, body.address, body.ref, req.params.id,
    );
    writeLog(db, actor, `Edited speakers ${body.name}`);
    audio.reload();
    void audio.poll();
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/audio/zones/:id', async (req) => {
    const actor = ready(req, 'layout.edit');
    const name = zoneName(req.params.id);
    db.prepare('DELETE FROM audio_zones WHERE id = ?').run(req.params.id);
    writeLog(db, actor, `Removed speakers ${name}`);
    audio.reload();
    return { ok: true };
  });

  // ---- Connecting Sonos ----

  app.get('/api/audio/sonos', async (req) => {
    ready(req, 'layout.edit');
    return audio.sonos.status();
  });

  app.post('/api/audio/sonos/start', async (req) => {
    ready(req, 'layout.edit');
    const body = parse(sonosSchema, req.body);
    if (audio.simulated) throw new UserError(409, 'practice', "Practice mode can't connect to Sonos.");
    return { url: audio.sonos.start(body) };
  });

  app.post('/api/audio/sonos/finish', async (req) => {
    const actor = ready(req, 'layout.edit');
    await audio.sonos.finish(parse(z.object({ pasted: z.string().trim().max(4000) }), req.body).pasted);
    writeLog(db, actor, 'Connected Sonos');
    return { ok: true };
  });

  app.delete('/api/audio/sonos', async (req) => {
    const actor = ready(req, 'layout.edit');
    audio.sonos.disconnect();
    writeLog(db, actor, 'Disconnected Sonos');
    return { ok: true };
  });
}
