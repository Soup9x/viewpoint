import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { GameSettings, GamesView, Permission } from '../../shared/types.ts';
import type { Actor } from '../auth.ts';
import { writeLog, type Db } from '../db.ts';
import type { Listings } from './listings.ts';

interface Options {
  db: Db;
  games: Listings;
  ready: (req: FastifyRequest, permission?: Permission) => Actor;
  parse: <T extends z.ZodType>(schema: T, body: unknown) => z.infer<T>;
  /** Tells every open screen that listings were turned on or off. */
  changed: () => void;
}

const keySchema = z.object({
  key: z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Enter the key exactly as TheSportsDB shows it.'),
});
const numbersSchema = z.object({
  channels: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        number: z.string().trim().regex(/^\d{1,4}(-\d)?$/, 'A channel number looks like 206 or 663-3.').nullable(),
      }),
    )
    .max(500),
});

/** Switching the TVs goes through /api/apply like any other input change, so the same checks apply. */
export function gameRoutes(app: FastifyInstance, { db, games, ready, parse, changed }: Options) {
  app.get('/api/games', async (req): Promise<GamesView> => {
    ready(req);
    return games.view();
  });

  app.get('/api/games/settings', async (req): Promise<GameSettings> => {
    ready(req, 'layout.edit');
    return games.settings();
  });

  app.put('/api/games/key', async (req) => {
    const actor = ready(req, 'layout.edit');
    await games.connect(parse(keySchema, req.body).key);
    writeLog(db, actor, 'Connected game listings');
    changed();
    return { ok: true };
  });

  app.delete('/api/games/key', async (req) => {
    const actor = ready(req, 'layout.edit');
    games.disconnect();
    writeLog(db, actor, 'Disconnected game listings');
    changed();
    return { ok: true };
  });

  app.put('/api/games/numbers', async (req) => {
    const actor = ready(req, 'layout.edit');
    games.setNumbers(parse(numbersSchema, req.body).channels);
    writeLog(db, actor, 'Changed the channel numbers for games');
    return { ok: true };
  });
}
