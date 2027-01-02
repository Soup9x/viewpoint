/** What the server console shows. Kept apart from types.ts, because the staff app never uses it. */

export type LogLevel = 'info' | 'warning' | 'error';
export const LOG_LEVELS: readonly LogLevel[] = ['info', 'warning', 'error'];

export interface ServerLogEntry {
  id: number;
  at: number;
  level: LogLevel;
  message: string;
  /** Technical details, such as where in the code it happened. */
  detail?: string;
}

/** The same problem, however often it happened. */
export interface Problem {
  level: 'warning' | 'error';
  message: string;
  detail?: string;
  count: number;
  firstAt: number;
  lastAt: number;
}

export interface UsageSample {
  at: number;
  /** Percent of the whole server's processors, across everything running on it. */
  cpu: number;
  /** Percent of the server's memory in use, by everything running on it. */
  memory: number;
  /** Bytes of memory Viewpoint itself uses. */
  app: number;
}

export interface Notice {
  level: 'warning' | 'error';
  text: string;
  help: string;
}

export interface Overview {
  now: number;
  startedAt: number;
  demo: boolean;
  version: string;
  node: string;
  system: string;
  cores: number;
  usage: UsageSample;
  history: UsageSample[];
  memoryTotal: number;
  /** Null when there is no data folder, as in the demo. */
  disk: { free: number; total: number } | null;
  databaseSize: number;
  openScreens: number;
  /** `lastSent` TVs use infrared, so nobody can know whether they answer. */
  tvs: {
    answering: number;
    silent: string[];
    lastSent: number;
    /** TVs on the floor plan that nobody has connected yet. Left out of the other counts. */
    notConnected: number;
  };
  notices: Notice[];
  errorsToday: number;
}

export interface Updates {
  version: string;
  /** Null when this copy wasn't made by the installer, so there's nothing to compare. */
  commit: string | null;
  builtAt: number | null;
  startedAt: number;
  /** Where updates come from, as "owner/name". Fixed in the code, so nobody can point a server at other software from here. */
  repo: string;
  /** The server has the helper that installs updates. Without it, they're installed in a terminal. */
  canInstall: boolean;
  /** The last answer from GitHub since Viewpoint started. */
  found: UpdateCheck | null;
  /** Updates started from this page, newest first. */
  runs: UpdateRun[];
  backups: { name: string; at: number; size: number }[];
}

export const UPDATE_STEPS = ['download', 'build', 'install'] as const;
export type UpdateStep = (typeof UPDATE_STEPS)[number];

export interface UpdateRun {
  id: string;
  at: number;
  by: string;
  from: string;
  to: string;
  /** `stopped` means it never said how it ended, such as after a power cut. */
  state: 'working' | 'installed' | 'failed' | 'stopped';
  /** Null while the server hasn't started on it, and once it's over. */
  step: UpdateStep | null;
  endedAt: number | null;
  log: string | null;
}

export interface UpdateCheck {
  at: number;
  /** The newest commit on main when it was checked. Exactly this one gets installed. */
  commit: string;
  /** This copy has changes main doesn't, such as one made from another branch. It can't be updated from the page. */
  apart: boolean;
  /** How many changes GitHub has that this copy doesn't. */
  behind: number;
  /** The newest of them, newest first. */
  changes: { title: string; at: number }[];
}
