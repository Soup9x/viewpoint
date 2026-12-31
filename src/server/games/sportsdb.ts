import { z } from 'zod';

/** A game on one US channel. The same game appears once per channel. */
export interface Airing {
  gameId: string;
  title: string;
  sport: string;
  startsAt: number;
  channel: string;
}

/** The message is shown to staff, and never includes the key. */
export class ListingsError extends Error {}

const text = z.string().trim().min(1).max(200);
const rowSchema = z.object({
  idEvent: text,
  strEvent: text,
  strSport: text.nullish(),
  strCountry: text,
  strChannel: text,
  /** UTC, as "2026-01-31 23:00:00". */
  strTimeStamp: z.string().regex(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d/),
});
const answerSchema = z.object({ tvevents: z.array(z.unknown()).nullable() });

/**
 * One UTC day of US sports on TV, from TheSportsDB: https://www.thesportsdb.com/documentation
 * Its terms allow commercial use with a paid key, and each install uses its own.
 * The key is part of the address, so never log or show the address.
 */
export async function airingsOn(day: string, key: string, fetcher: typeof fetch): Promise<Airing[]> {
  let res: Response;
  try {
    res = await fetcher(`https://www.thesportsdb.com/api/v1/json/${encodeURIComponent(key)}/eventstv.php?d=${day}&a=United_States`, {
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ListingsError("Can't reach TheSportsDB. Check the server's internet connection.");
  }
  if (res.status === 429) throw new ListingsError('TheSportsDB asked Viewpoint to slow down. It will try again soon.');
  if (res.status >= 500) throw new ListingsError('TheSportsDB is having trouble. Viewpoint will try again soon.');
  const answer = answerSchema.safeParse(res.ok ? await res.json().catch(() => null) : null);
  if (!answer.success) throw new ListingsError("TheSportsDB didn't accept the key, or its answer made no sense.");
  return (answer.data.tvevents ?? []).flatMap((raw) => {
    const row = rowSchema.safeParse(raw);
    if (!row.success || !/^(united states|usa?)$/i.test(row.data.strCountry)) return [];
    const { idEvent, strEvent, strSport, strChannel, strTimeStamp } = row.data;
    const startsAt = Date.parse(`${strTimeStamp.slice(0, 19).replace(' ', 'T')}Z`);
    if (Number.isNaN(startsAt)) return [];
    return [{ gameId: idEvent, title: strEvent, sport: strSport ?? '', startsAt, channel: strChannel }];
  });
}
