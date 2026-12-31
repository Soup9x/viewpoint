import type { FastifyInstance, FastifyRequest } from 'fastify';
import { LOG_LEVELS, type LogLevel, type Problem, type ServerLogEntry } from '../shared/console.ts';
import { UserError } from './errors.ts';
import type { Monitor } from './monitor.ts';
import type { ServerLog } from './server-log.ts';

const WEEK = 7 * 24 * 3600_000;

/**
 * Phones say what they are, unless someone switches on "desktop site". That's fine: this keeps the console out of
 * the phone app, and `guard` is what keeps people out who aren't admins.
 */
export const isPhone = (req: FastifyRequest) =>
  req.headers['sec-ch-ua-mobile'] === '?1' || /iPhone|iPod|Android.+Mobile|Windows Phone/i.test(req.headers['user-agent'] ?? '');

interface ConsoleOptions {
  monitor: Monitor;
  log: ServerLog;
  /** Throws unless this is an admin signed in with a password. */
  guard: (req: FastifyRequest) => void;
  openScreens: () => number;
}

/** The server console. Every route is only for admins, and nothing here can change a TV. */
export function consoleRoutes(app: FastifyInstance, { monitor, log, guard, openScreens }: ConsoleOptions) {
  const check = (req: FastifyRequest) => {
    guard(req);
    if (isPhone(req)) throw new UserError(403, 'computer_only', 'The server console opens on a computer, not a phone.');
  };

  app.get<{ Querystring: { hours?: string } }>('/api/console/overview', async (req) => {
    check(req);
    return monitor.overview(req.query.hours === '24' ? 24 : 1, openScreens());
  });

  app.get('/api/console/problems', async (req): Promise<Problem[]> => {
    check(req);
    return log.problems(Date.now() - WEEK);
  });

  app.get<{ Querystring: { level?: string; search?: string; before?: string } }>('/api/console/logs', async (req): Promise<ServerLogEntry[]> => {
    check(req);
    const { level, search, before } = req.query;
    const known = LOG_LEVELS.includes(level as LogLevel);
    return log.list({
      ...(known && { levels: [level as LogLevel] }),
      search: String(search ?? '').slice(0, 100),
      before: Number(before) || Infinity,
    });
  });

  app.get('/api/console/logs.txt', async (req, reply) => {
    check(req);
    const lines = log.list({ limit: Infinity }).reverse().map((e) =>
      `${new Date(e.at).toISOString()} ${e.level.toUpperCase().padEnd(7)} ${e.message}${e.detail ? `\n    ${e.detail.replaceAll('\n', '\n    ')}` : ''}`);
    return reply
      .header('Content-Type', 'text/plain; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="viewpoint-log.txt"')
      .send(`${lines.join('\n')}\n`);
  });

  app.get('/api/console/updates', async (req) => {
    check(req);
    return monitor.updates();
  });

  app.post('/api/console/updates/check', async (req) => {
    check(req);
    return monitor.checkForUpdates();
  });
}
