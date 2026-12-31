/**
 * National channels on DIRECTV for Business, from its Commercial Xtra Pack lineup (effective 2026-08-19)
 * and, for the last eight, its sports and satellite lineups (November 2026). Left out on purpose: local
 * stations and regional sports networks, because their numbers and availability depend on where the bar is.
 */
const NATIONAL: Record<string, string> = {
  espn: '206', espn2: '209', espnu: '208', espnews: '207',
  foxsports1: '219', fs1: '219', foxsports2: '618', fs2: '618',
  nflnetwork: '212', nbatv: '216', nhlnetwork: '215', mlbnetwork: '213',
  golf: '218', golfchannel: '218', tennischannel: '217', cbssportsnetwork: '221',
  tnt: '245', tbs: '247', trutv: '246', usa: '242', usanetwork: '242',
  bigtennetwork: '610', secnetwork: '611', accnetwork: '612', foxsoccerplus: '621',
  espndeportes: '466', foxdeportes: '465', tudn: '464', willow: '625',
};

/** "ESPN 2 US" and "ESPN2" are one channel. The plus stays, because ESPN+ is a streaming service and ESPN isn't. */
export const channelKey = (name: string) => name.toLowerCase().trim().replace(/\s+(us|usa)$/, '').replace(/[^a-z0-9+]/g, '');

export const nationalNumber = (key: string): string | null => (Object.hasOwn(NATIONAL, key) ? NATIONAL[key]! : null);
