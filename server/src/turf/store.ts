import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { SAVE_INTERVAL_MS } from './config';

/** A human player account. The login code itself is never stored, only its SHA-256 (hex). */
export interface PlayerRec {
  id: string;
  name: string;
  codeHash: string;
  crewId: string | null;
  /** Turf-clock second the account was created. */
  created: number;
  /** Turf-clock second this player last created a crew (null = never: the next one is a starter crew). */
  crewCreatedAt: number | null;
  /** Turf-clock second of the last login or logout (a crew none of whose members was seen for CREW_INACTIVE goes dormant). */
  lastSeen: number;
  /** The crew this player was last in (set on leaving or inactivity); may be rejoined while it is dormant. */
  prevCrewId: string | null;
}

export interface CrewRec {
  id: string;
  name: string;
  /** One of CREW_COLOURS. */
  colour: string;
  /** Player ids, at most CREW_MAX_MEMBERS. */
  members: string[];
  /** Crew bank in $ (the only money there is). */
  bank: number;
  /** Turf-clock second of creation. */
  created: number;
  /** Join code (INVITE_LENGTH chars of INVITE_ALPHABET), unique among crews. */
  invite: string;
  founder: string;
  /** True when this was its founder's first crew: gets starting turf + protection (Task 4). */
  starter: boolean;
  /** Immune to player-crew attacks until this turf second (0 = never protected). */
  protectedUntil: number;
  /** Turf second its last member left (null = active). Blocks revert over 48 h (Task 4). */
  dormantSince: number | null;
  /** Home block (immune to bot-gang raids); set when starting turf is granted (Task 4). */
  home: number | null;
}

/** An abstract offline raid by a bot gang (Task 4). */
export interface RaidRec {
  at: number;
  crewId: string;
  blockId: number;
  gang: string;
  /** True when the gang took the block. */
  won: boolean;
}

/** A hired extra block defender (Task 6). */
export interface HireRec {
  crewId: string;
  blockId: number;
  until: number;
}

/** What happened to a player's crew while the player was offline ("Mientras no estabas", Task 4). */
export interface AwayRec {
  /** Turf second the player went offline. */
  since: number;
  /** The last AWAY_KEEP block ids per category (the counts are the totals), so a player who never returns stays small. */
  lost: number[];
  won: number[];
  defended: number[];
  lostCount: number;
  wonCount: number;
  defendedCount: number;
  income: number;
}

/** Block ids kept per away category. */
export const AWAY_KEEP = 10;

export function emptyAway(since: number): AwayRec {
  return { since, lost: [], won: [], defended: [], lostCount: 0, wonCount: 0, defendedCount: 0, income: 0 };
}

export interface WorldData {
  version: 1;
  /** Turf clock, seconds. */
  clock: number;
  players: PlayerRec[];
  crews: CrewRec[];
  /** Block id -> owner id (crew id or bot gang id). */
  owners: Record<number, string>;
  raids: RaidRec[];
  hires: HireRec[];
  /** Player id -> away summary (exists while the player is offline). */
  away: Record<string, AwayRec>;
  /** Territory: turf second up to which income/raids/shuffles/decay have been resolved. */
  turfAt: number;
  /** Territory: turf second of the next gang-vs-gang border flip (null = not scheduled yet). */
  nextShuffle: number | null;
  /** Territory: crew id -> turf second of its next raid (only while the crew is offline). */
  nextRaid: Record<string, number>;
  /** Territory: dormant crew id -> turf second its next block reverts to a bot gang. */
  decayNext: Record<string, number>;
  /** Territory: crew id -> block-seconds of income earned but not yet paid as whole dollars. */
  incomeAcc: Record<string, number>;
  /** SHA-256 (hex) of the blocks.json bytes the owners/ids refer to (null = not recorded yet). */
  blocksHash: string | null;
  /** Block id -> centroid [x, y] of that blocks.json, so a regenerated one can be remapped (MG_REMAP_BLOCKS=1). */
  blockCentroids: Record<number, [number, number]> | null;
}

export function emptyWorld(): WorldData {
  return {
    version: 1, clock: 0, players: [], crews: [], owners: {}, raids: [], hires: [], away: {},
    turfAt: 0, nextShuffle: null, nextRaid: {}, decayNext: {}, incomeAcc: {}, blocksHash: null, blockCentroids: null,
  };
}

/** The newest world-file version this build understands. */
export const WORLD_VERSION = 1;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : []);
const rec = <T>(v: unknown): Record<string, T> => (isObj(v) ? v as Record<string, T> : {});

/**
 * Fills defaults for every field a version-1 file may lack (written by an older build of the same
 * version), in place. New WorldData fields get their default here and the version stays 1.
 */
export function migrate(v: Record<string, unknown>): WorldData {
  const clock = num(v.clock, 0);
  const players = arr<Record<string, unknown>>(v.players);
  for (const p of players) {
    if (p.crewId === undefined) p.crewId = null;
    if (p.crewCreatedAt === undefined) p.crewCreatedAt = null;
    p.created = num(p.created, 0);
    p.lastSeen = num(p.lastSeen, clock); // older files: seen "now", so no crew goes dormant on upgrade
    if (p.prevCrewId === undefined) p.prevCrewId = null;
  }
  const crews = arr<Record<string, unknown>>(v.crews);
  for (const c of crews) {
    c.members = arr(c.members);
    c.bank = num(c.bank, 0);
    c.created = num(c.created, 0);
    if (typeof c.starter !== 'boolean') c.starter = false;
    c.protectedUntil = num(c.protectedUntil, 0);
    if (c.dormantSince === undefined) c.dormantSince = null;
    if (c.home === undefined) c.home = null;
  }
  return {
    version: 1,
    clock,
    players: players as unknown as PlayerRec[],
    crews: crews as unknown as CrewRec[],
    owners: rec<string>(v.owners),
    raids: arr<RaidRec>(v.raids),
    hires: arr<HireRec>(v.hires),
    away: migrateAway(rec<Record<string, unknown>>(v.away)),
    turfAt: num(v.turfAt, clock),
    nextShuffle: typeof v.nextShuffle === 'number' && Number.isFinite(v.nextShuffle) ? v.nextShuffle : null,
    nextRaid: rec<number>(v.nextRaid),
    decayNext: rec<number>(v.decayNext),
    incomeAcc: rec<number>(v.incomeAcc),
    blocksHash: typeof v.blocksHash === 'string' ? v.blocksHash : null,
    blockCentroids: isObj(v.blockCentroids) ? v.blockCentroids as Record<number, [number, number]> : null,
  };
}

function migrateAway(away: Record<string, Record<string, unknown>>): Record<string, AwayRec> {
  const out: Record<string, AwayRec> = {};
  for (const [pid, r] of Object.entries(away)) {
    if (!isObj(r)) continue;
    const a = emptyAway(num(r.since, 0));
    for (const k of ['lost', 'won', 'defended'] as const) {
      const ids = arr<number>(r[k]);
      a[k] = ids.slice(-AWAY_KEEP);
      a[`${k}Count`] = num(r[`${k}Count`], ids.length);
    }
    a.income = num(r.income, 0);
    out[pid] = a;
  }
  return out;
}

class NewerWorldError extends Error {}

/** Shape check of a parsed world file (top level), then migration; anything else counts as corrupt. */
function asWorld(v: unknown): WorldData | null {
  if (isObj(v) && typeof v.version === 'number' && v.version > WORLD_VERSION) {
    throw new NewerWorldError(`version ${v.version} was written by a newer build (this one reads ${WORLD_VERSION})`);
  }
  if (!isObj(v) || v.version !== 1 || typeof v.clock !== 'number' || !Number.isFinite(v.clock)) return null;
  if (!Array.isArray(v.players) || !Array.isArray(v.crews)) return null;
  for (const k of ['raids', 'hires'] as const) if (v[k] !== undefined && !Array.isArray(v[k])) return null;
  for (const k of ['owners', 'away'] as const) if (v[k] !== undefined && !isObj(v[k])) return null;
  return migrate(v);
}

/** File operations the store uses; injectable so tests can simulate a crash mid-write. */
export interface StoreFs {
  writeFile(path: string, data: string): void;
  rename(from: string, to: string): void;
  copy(from: string, to: string): void;
}

/** Writes and fsyncs, so the rename never publishes a file whose bytes are still in the page cache. */
function writeDurable(path: string, data: string): void {
  const fd = openSync(path, 'w');
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

const realFs: StoreFs = { writeFile: writeDurable, rename: renameSync, copy: copyFileSync };

export interface StoreOptions {
  fs?: Partial<StoreFs>;
  /** Minimum ms between writes (default SAVE_INTERVAL_MS). */
  minIntervalMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

/**
 * The JSON world file. Writes are atomic (temp file + rename) and the previous file is kept as
 * `<path>.bak`; a crash at any point leaves at least one intact copy. Loading falls back to the
 * backup when the main file is missing or unreadable, and throws when neither is usable (never
 * silently starts an empty world over a damaged one).
 */
export class WorldStore {
  private readonly fs: StoreFs;
  private readonly minInterval: number;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;
  private pending: WorldData | null = null;
  private lastWrite = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly path: string, opts: StoreOptions = {}) {
    this.fs = { ...realFs, ...opts.fs };
    this.minInterval = opts.minIntervalMs ?? SAVE_INTERVAL_MS;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((m) => console.error(`[world] ${m}`));
  }

  get bakPath(): string { return `${this.path}.bak`; }
  private get tmpPath(): string { return `${this.path}.tmp`; }

  private read(path: string): { data: WorldData } | { error: string } {
    if (!existsSync(path)) return { error: 'missing' };
    try {
      const data = asWorld(JSON.parse(readFileSync(path, 'utf8')));
      return data ? { data } : { error: 'not a version-1 world' };
    } catch (e) {
      if (e instanceof NewerWorldError) throw e;
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Throws on a file from a newer build (never falls back to .bak over it: that would lose its data on the next write). */
  load(): WorldData {
    let main: ReturnType<WorldStore['read']>;
    try {
      main = this.read(this.path);
    } catch (e) {
      throw new Error(`world file ${this.path}: ${e instanceof Error ? e.message : String(e)}; refusing to load it`);
    }
    if ('data' in main) return main.data;
    let bak: ReturnType<WorldStore['read']>;
    try {
      bak = this.read(this.bakPath);
    } catch (e) {
      throw new Error(`world file ${this.path} unusable (${main.error}) and ${this.bakPath}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if ('data' in bak) {
      this.log(`WARNING: ${this.path} is unusable (${main.error}); loaded the backup ${this.bakPath} (clock ${bak.data.clock} s)`);
      return bak.data;
    }
    if (main.error === 'missing' && bak.error === 'missing') {
      this.log(`no world file at ${this.path}: starting a NEW empty world`);
      return emptyWorld();
    }
    throw new Error(`world file unusable: ${this.path} (${main.error}) and ${this.bakPath} (${bak.error}); refusing to start an empty world`);
  }

  /**
   * Queues `data` for writing; writes now if the last write is older than the interval, else on a
   * timer. Never throws: a failed write is logged and retried by the next save (only flush throws).
   */
  save(data: WorldData): void {
    this.pending = data;
    const wait = this.lastWrite + this.minInterval - this.now();
    if (wait <= 0) {
      this.tryWrite();
      return;
    }
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.tryWrite();
      }, wait);
      this.timer.unref?.();
    }
  }

  /** Writes any pending data now (shutdown). */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.write();
  }

  private tryWrite(): void {
    try {
      this.write();
    } catch (e) {
      this.log(`save failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private write(): void {
    const data = this.pending;
    if (!data) return;
    this.lastWrite = this.now();
    mkdirSync(dirname(this.path), { recursive: true });
    this.fs.writeFile(this.tmpPath, JSON.stringify(data));
    // Copy (not move) the current file to .bak, so the main path is never absent.
    if (existsSync(this.path) && 'data' in this.read(this.path)) this.fs.copy(this.path, this.bakPath);
    this.fs.rename(this.tmpPath, this.path);
    if (this.pending === data) this.pending = null;
  }
}
