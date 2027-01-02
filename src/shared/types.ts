/** Types and rules shared by the server and the web app. */

export const PERMISSIONS = {
  'screens.change': 'Change what TVs show',
  'screens.power': 'Turn TVs on and off',
  'group.control': 'Control the shared TV group',
  'presets.use': 'Use presets',
  'presets.edit': 'Create and edit presets',
  'schedules.edit': 'Set schedules for the whole building',
  'audio.control': 'Change volume and music',
  'log.view': 'Read the activity log',
  'users.manage': 'Add people and assign roles',
  'layout.edit': 'Edit the floor plan and devices',
  'roles.manage': 'Edit roles',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

/** Admin work always needs a password sign-in, never just a tablet PIN. */
export const PASSWORD_ONLY: readonly Permission[] = ['users.manage', 'layout.edit', 'roles.manage'];

export type BoxKind = 'directv' | 'everpass' | 'roku';
export const BOX_LABEL: Record<BoxKind, string> = {
  directv: 'DIRECTV',
  everpass: 'EverPass',
  roku: 'Roku',
};

/** How Viewpoint reaches a device. IR is one-way, so it can never be confirmed. */
export type Control = 'network' | 'cloud' | 'ir';
export type Brand = 'LG' | 'Samsung' | 'Hisense' | 'Other';

/** Real TVs Viewpoint can control over the local network. */
export const LINK_PROTOCOLS = {
  lg: 'LG smart TV',
  samsung: 'Samsung business display',
  sony: 'Sony BRAVIA',
} as const;
export type LinkProtocol = keyof typeof LINK_PROTOCOLS;

/** A real TV that answered a search of the network. */
export interface NearbyTv {
  host: string;
  /** What the TV calls itself. Empty `model` means it didn't say. */
  name: string;
  model: string;
  brand: LinkProtocol;
  /** False for Samsung's home TVs, which need infrared. */
  controllable: boolean;
}

/** TVs with known infrared codes, for the ones the network can't control. */
export const IR_CODES = {
  samsung: 'Samsung',
  hisense: 'Hisense',
  roku: 'Roku TV (TCL and others)',
  lg: 'LG',
} as const;
export type IrCodes = keyof typeof IR_CODES;

/** For people who set up devices. Keys and PINs never leave the server. */
export interface TvLinkRow {
  tvId: string;
  protocol: LinkProtocol | 'ir';
  /** The TV's own address, or its infrared sender's. */
  host: string;
  /** Infrared only: which output on the sender, and whose codes. */
  output: number | null;
  codes: IrCodes | null;
  model: string;
  /** False when Viewpoint doesn't know the hardware address it needs to wake the TV. */
  canWake: boolean;
}

/** Size of the floor plan in plan units. Tiles and rooms are placed in these units. */
export const PLAN = { w: 100, h: 72 } as const;
const TILES = {
  /** Room for a program title and its channel. */
  full: { single: { w: 13, h: 14.5 }, group: { w: 27.5, h: 14.5 } },
  /** Power and input only, so more of the drawn bar stays visible. */
  small: { single: { w: 11.5, h: 10.5 }, group: { w: 26, h: 10.5 } },
} as const;
export const tileSize = (kind: ScreenKind, channels: boolean) => TILES[channels ? 'full' : 'small'][kind];

/** Things drawn on the floor plan so people recognize the room. They don't do anything. */
export const FIXTURES = {
  bar: { label: 'Bar counter', w: 24, h: 4 },
  table: { label: 'Table', w: 6, h: 5 },
  round: { label: 'Round table', w: 5, h: 5 },
  wall: { label: 'Wall', w: 16, h: 1 },
  door: { label: 'Door', w: 5, h: 1 },
  text: { label: 'Text', w: 12, h: 3 },
} as const;
export type FixtureKind = keyof typeof FIXTURES;
export interface Fixture {
  id: string;
  kind: FixtureKind;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Fetched from /api/plan-picture/:id. It has the plan's own shape, so it lines up with the TVs at any size. */
export interface PlanPicture {
  id: string;
  /** False: only a guide to draw over in Setup. */
  shown: boolean;
}

export interface Area {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TvView {
  id: string;
  name: string;
  brand: Brand;
  control: Control;
  power: boolean;
  /** False when the state is only the last command sent, not a reading. */
  sure: boolean;
  online: boolean;
  /** False until someone connects the real TV in Setup. Nothing is sent to it, and its state is unknown. */
  connected: boolean;
}

export interface Playing {
  contentId: string;
  title: string;
  detail: string;
  /** The EverPass event finished, so the screen needs a new pick. */
  ended: boolean;
}

export interface BoxView {
  id: string;
  kind: BoxKind;
  input: number;
  control: Control;
  online: boolean;
  sure: boolean;
  playing: Playing | null;
}

export type ScreenKind = 'single' | 'group';

export interface ScreenView {
  id: string;
  name: string;
  areaId: string;
  x: number;
  y: number;
  kind: ScreenKind;
  /** This screen's sound can feed the speakers around the building. */
  houseAudio: boolean;
  tvs: TvView[];
  boxes: BoxView[];
  activeBoxId: string | null;
  /** False when the input is only the last command sent. */
  inputSure: boolean;
  busy: boolean;
  error: string | null;
  /** What this signed-in person may do here. */
  can: { change: boolean; power: boolean };
}

export interface Program {
  title: string;
  league: string;
  game: boolean;
  startsAt: number;
  endsAt: number;
}

export interface Channel {
  id: string;
  number: number;
  name: string;
  now: Program;
  next: Program;
}

export interface LiveEvent extends Program {
  id: string;
  live: boolean;
}

export interface Catalog {
  channels: Channel[];
  events: LiveEvent[];
}

export interface PresetItem {
  screenId: string;
  /** Which TVs are on. */
  on: string[];
  boxId: string | null;
  contentId: string | null;
}

export interface Preset {
  id: string;
  name: string;
  items: PresetItem[];
  sound: PresetSound[];
}

/** What a preset does to one set of speakers. */
export interface PresetSound {
  zoneId: string;
  /** Null leaves the volume alone, for speakers whose volume is fixed. */
  volume: number | null;
  muted: boolean;
}

/** Times before this belong to the night before, so a bar's Friday can end at 1:30 on Saturday morning. */
export const DAY_START = '05:00';

export interface ScheduleInput {
  name: string;
  /** Null turns every TV off. */
  presetId: string | null;
  /** 0 is Sunday. */
  days: number[];
  /** HH:MM on a 24-hour clock, in the bar's time zone. */
  time: string;
  active: boolean;
}
export interface ScheduleView extends ScheduleInput {
  id: string;
  /** `date` is the bar's day it belongs to, which can be the day before `at`. */
  next: { at: number; date: string; changed: boolean } | null;
}

/** A holiday, a late night or a one-time change. */
export interface SpecialDay {
  /** YYYY-MM-DD */
  date: string;
  name: string;
  /** Nothing runs, except schedules listed in `changes`. */
  closed: boolean;
  /** By schedule: a different time, or null to skip it. */
  changes: Record<string, string | null>;
}

export interface SchedulePage {
  timeZone: string;
  /** False until someone picks one or saves the first schedule. */
  timeZoneSet: boolean;
  today: string;
  schedules: ScheduleView[];
  specialDays: SpecialDay[];
}

export interface UndoInfo {
  batchId: string;
  label: string;
}

export interface Snapshot {
  siteName: string;
  /** Started with `--demo`: every TV here is a pretend one. */
  demo: boolean;
  /** Channel and event picking. Off at launch, when Viewpoint only talks to the TVs. */
  channels: boolean;
  now: number;
  areas: Area[];
  fixtures: Fixture[];
  /** A picture of the real floor plan, behind everything else. Only people who can edit the layout get a hidden one. */
  picture: PlanPicture | null;
  screens: ScreenView[];
  presets: Preset[];
  catalog: Catalog;
  undo: UndoInfo | null;
}

export interface Change {
  screenId: string;
  power?: boolean;
  /** For a shared group: only these TVs. Leave out for all of them. */
  tvIds?: string[];
  boxId?: string;
  contentId?: string;
}

export interface ApplyResult {
  batchId: string | null;
  applied: number;
  skipped: { screen: string; reason: string }[];
}

export interface Role {
  id: string;
  name: string;
  /** Higher ranks can manage lower ones. Admin is 100. */
  rank: number;
  permissions: Permission[];
  /** Limits people in this role to the areas set on their account. */
  areaScoped: boolean;
}

/** Starting points an admin can pick from when creating a role. A new install has only Admin. */
export const ROLE_TEMPLATES: Role[] = [
  {
    id: 'manager', name: 'Manager', rank: 50, areaScoped: false,
    permissions: ['screens.change', 'screens.power', 'group.control', 'presets.use', 'presets.edit', 'schedules.edit', 'audio.control', 'log.view', 'users.manage'],
  },
  {
    id: 'shift-lead', name: 'Shift lead', rank: 30, areaScoped: false,
    permissions: ['screens.change', 'screens.power', 'group.control', 'presets.use', 'audio.control'],
  },
  { id: 'staff', name: 'Staff', rank: 10, areaScoped: true, permissions: ['screens.change'] },
];

export interface Me {
  id: string;
  name: string;
  roleId: string;
  roleName: string;
  rank: number;
  permissions: Permission[];
  via: 'password' | 'pin';
  mustChangePassword: boolean;
  hasPin: boolean;
  /** Two-step sign-in is on. */
  twoStep: boolean;
  /** An admin requires it, and it isn't set up yet. */
  mustSetUpTwoStep: boolean;
}

export interface SessionInfo {
  needsSetup: boolean;
  demo: boolean;
  siteName: string;
  me: Me | null;
  tablet: { name: string; people: { id: string; name: string }[] } | null;
  /** Lets a device trust the certificate Viewpoint made for itself. Null when it isn't using one. */
  certificate: { fingerprint: string } | null;
  /** The real name whose certificate works right now. Only for people who are signed in. */
  trustedName: string | null;
  /** Tells an admin that the trusted certificate needs attention before it runs out. */
  addressProblem: string | null;
}

/** How Viewpoint proves to Let's Encrypt that the bar owns the name. */
export type DnsMethod = 'cloudflare' | 'manual';

/** A real domain name for Viewpoint, with a certificate every device already trusts. */
export interface TrustedAddress {
  name: string | null;
  method: DnsMethod;
  hasToken: boolean;
  /** Talking to Let's Encrypt right now. */
  working: boolean;
  /** When the certificate for this name runs out. Null until there is one. */
  validUntil: number | null;
  renewFrom: number | null;
  /** A device has opened Viewpoint at this name, so the network knows where to find it. */
  opened: boolean;
  /** This server's own address, for pointing the name at it. Null when it isn't clear which one it is. */
  serverAddress: string | null;
  /** The DNS record someone has to add by hand. */
  record: { name: string; value: string } | null;
  problem: string | null;
}

export interface UserRow {
  id: string;
  name: string;
  username: string;
  roleId: string;
  areaIds: string[];
  grants: Permission[];
  denies: Permission[];
  active: boolean;
  hasPin: boolean;
  twoStep: boolean;
}

/** Names of what's left of the made-up bar that older versions put in new installs. */
export interface SampleLeft {
  tvs: string[];
  presets: string[];
}

export interface TabletRow {
  id: string;
  name: string;
  createdAt: number;
}

export interface LogRow {
  id: number;
  at: number;
  who: string;
  what: string;
  ok: boolean;
}

export interface ScreenInput {
  name: string;
  areaId: string;
  kind: ScreenKind;
  houseAudio: boolean;
  tvs: { id?: string; name: string; brand: Brand; control: 'network' | 'ir' }[];
  boxes: { id?: string; kind: BoxKind; input: number; control: Control }[];
}

/** Speaker systems with a documented control interface. See docs/plan.md for the ones left out. */
export const AUDIO_LABEL = {
  bluos: 'Bluesound (BluOS)',
  heos: 'Denon or Marantz (HEOS)',
  sonos: 'Sonos',
} as const;
export type AudioKind = keyof typeof AUDIO_LABEL;

export interface AudioState {
  /** Null when the player's volume is fixed, so it's set on the amplifier instead. */
  volume: number | null;
  muted: boolean;
  playing: boolean;
}

export interface AudioZoneView {
  id: string;
  name: string;
  kind: AudioKind;
  /** Null when these speakers aren't tied to one room. */
  areaId: string | null;
  /** The last thing the speaker reported. Null until it has answered once. */
  state: AudioState | null;
  online: boolean;
  busy: boolean;
  error: string | null;
  can: boolean;
}

/** What the web app receives: every TV, and every speaker zone. */
export interface LiveState extends Snapshot {
  audio: AudioZoneView[];
  audioSimulated: boolean;
  /** Game listings are connected, or made up in the demo. */
  gamesOn: boolean;
}

export interface AudioChange {
  volume?: number;
  muted?: boolean;
  playing?: boolean;
}

export interface AudioZoneInput {
  name: string;
  kind: AudioKind;
  areaId: string | null;
  /** Network address. Empty for Sonos, which is reached through its cloud. */
  address: string;
  /** Which player at that address, in the maker's own numbering. */
  ref: string;
}
export type AudioZoneRow = AudioZoneInput & { id: string };

export interface FoundSpeaker {
  ref: string;
  name: string;
}

/** A speaker found by searching the network. */
export interface NearbySpeaker extends FoundSpeaker {
  kind: AudioKind;
  address: string;
  added: boolean;
}

export interface SonosStatus {
  connected: boolean;
  clientId: string;
  redirectUri: string;
}

/** A TV channel that has a game. */
export interface GameChannel {
  name: string;
  /** Its DIRECTV number, such as "206" or "663-3". Null when Viewpoint doesn't know one. */
  number: string | null;
}

export interface Game {
  id: string;
  title: string;
  sport: string;
  /** Listings don't say when a game ends. */
  startsAt: number;
  channels: GameChannel[];
}

export interface GamesView {
  source: 'live' | 'sample' | 'off';
  games: Game[];
  updatedAt: number | null;
  /** Why the newest try failed. The games are from `updatedAt`. */
  problem: string | null;
}

export interface GameSettings {
  connected: boolean;
  sample: boolean;
  channels: GameChannel[];
}
