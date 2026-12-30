import type { Catalog, Channel, LiveEvent, Playing, Program } from '../shared/types.ts';

/**
 * Sample listings for phase 1. Teams are made up and the schedule repeats, so
 * there is always something on. Phase 2 replaces this with what the real boxes report.
 */
const HOUR = 3_600_000;

type Slot = [title: string, league: string, hours: number];

const CHANNELS: { number: number; name: string; slots: Slot[] }[] = [
  { number: 206, name: 'ESPN', slots: [['Harbor City at Ridgeline', 'Football', 3], ['Sports Desk Live', '', 1], ['Lakemont at Stonebridge', 'Basketball', 2.5]] },
  { number: 209, name: 'ESPN2', slots: [['Fairview at Copper Hills', 'College football', 3.5], ['Midday Roundup', '', 1]] },
  { number: 219, name: 'FS1', slots: [['Union Bay at Northgate', 'Soccer', 2], ['Glenwood at Pine Valley', 'College basketball', 2.5]] },
  { number: 212, name: 'NFL Network', slots: [['Game Day Morning Show', '', 2], ['Football Classics', '', 3]] },
  { number: 215, name: 'NHL Network', slots: [['Iron Falls at White River', 'Hockey', 2.5], ['Hockey Tonight', '', 1]] },
  { number: 216, name: 'NBA TV', slots: [['Eastport at Summit City', 'Basketball', 2.5], ['Courtside', '', 1]] },
  { number: 213, name: 'MLB Network', slots: [['Hot Stove Report', '', 2], ['Diamond Classics', '', 3]] },
  { number: 218, name: 'Golf Channel', slots: [['Coastal Open, Round 2', 'Golf', 4], ['Range Session', '', 1]] },
  { number: 220, name: 'NBC Sports', slots: [['Westlake at Fort Mason', 'Hockey', 2.5], ['Racing Weekly', '', 1]] },
  { number: 202, name: 'CNN', slots: [['Newsroom', '', 2], ['The Evening Report', '', 2]] },
  { number: 360, name: 'Fox News', slots: [['News Hour', '', 2], ['Tonight', '', 2]] },
  { number: 362, name: 'Weather Channel', slots: [['Local and National Forecast', '', 3]] },
  { number: 231, name: 'Food Network', slots: [['Kitchen Challenge', '', 1], ['Diner Tour', '', 1]] },
  { number: 278, name: 'Discovery', slots: [['Workshop Rescue', '', 1], ['Deep Water', '', 1]] },
];

/** Each lane is one simulated EverPass stream with games back to back. */
const EVENT_LANES: { key: string; offset: number; slots: Slot[] }[] = [
  { key: 'a', offset: 0, slots: [['Harbor City at Ridgeline', 'Football', 3], ['Bayview at Granite City', 'Football', 3]] },
  { key: 'b', offset: 1, slots: [['Oak Harbor at Silverton', 'Football', 3], ['Mesa Verde at Clearwater', 'Football', 3]] },
  { key: 'c', offset: 0.5, slots: [['Redwood at Capital City', 'Football', 3], ['Rockport at Elm Grove', 'Football', 3]] },
  { key: 'd', offset: 1.5, slots: [['Kingsport vs. Albion', 'Soccer', 2], ['Rovers vs. Dunmore', 'Soccer', 2]] },
];

function programAt(slots: Slot[], at: number, offset = 0): Program {
  const total = slots.reduce((sum, s) => sum + s[2], 0) * HOUR;
  const shifted = at - offset * HOUR;
  let start = Math.floor(shifted / total) * total;
  for (const [title, league, hours] of slots) {
    const end = start + hours * HOUR;
    if (shifted < end) {
      return { title, league, game: league !== '', startsAt: start + offset * HOUR, endsAt: end + offset * HOUR };
    }
    start = end;
  }
  throw new Error('unreachable: every moment falls inside a slot');
}

export function catalogAt(now: number): Catalog {
  const channels: Channel[] = CHANNELS.map((c) => {
    const current = programAt(c.slots, now);
    return { id: `ch:${c.number}`, number: c.number, name: c.name, now: current, next: programAt(c.slots, current.endsAt) };
  });
  const events: LiveEvent[] = EVENT_LANES.flatMap((lane) => {
    const current = programAt(lane.slots, now, lane.offset);
    const next = programAt(lane.slots, current.endsAt, lane.offset);
    return [
      { ...current, id: `ev:${lane.key}:${current.startsAt}`, live: true },
      { ...next, id: `ev:${lane.key}:${next.startsAt}`, live: false },
    ];
  }).sort((a, b) => a.startsAt - b.startsAt);
  return { channels, events };
}

/** What a stored content id means right now. Unknown ids give null. */
export function describe(catalog: Catalog, contentId: string | null): Playing | null {
  if (!contentId) return null;
  const channel = catalog.channels.find((c) => c.id === contentId);
  if (channel) {
    return { contentId, title: channel.now.title, detail: `${channel.number} ${channel.name}`, ended: false };
  }
  if (!contentId.startsWith('ev:')) return null;
  const event = catalog.events.find((e) => e.id === contentId && e.live);
  if (event) return { contentId, title: event.title, detail: event.league, ended: false };
  return { contentId, title: 'Event ended', detail: 'Pick something new', ended: true };
}

export const contentFits = (contentId: string, kind: string) =>
  (kind === 'directv' && contentId.startsWith('ch:')) || (kind === 'everpass' && contentId.startsWith('ev:'));
