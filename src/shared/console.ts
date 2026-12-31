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
  simulated: boolean;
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
    /** Simulated TVs left out of the other counts, because some TVs are real. 0 while every TV is simulated. */
    practice: number;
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
  backups: { name: string; at: number; size: number }[];
}

export interface UpdateCheck {
  at: number;
  /** How many changes GitHub has that this copy doesn't. */
  behind: number;
  /** The newest of them, newest first. */
  changes: { title: string; at: number }[];
}
