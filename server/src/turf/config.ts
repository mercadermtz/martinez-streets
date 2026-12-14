/** Turf-side constants (the sim-side ones live in shared/src/constants.ts). Times are turf-clock seconds. */

export const HOUR = 3600;
export const DAY = 24 * HOUR;

/** World file location; override with MG_WORLD_FILE (tests use temp dirs). */
export const DEFAULT_WORLD_FILE = 'server/data/world.json';
/** The world file is written at most this often (plus on shutdown). */
export const SAVE_INTERVAL_MS = 5000;

export const CREW_MAX_MEMBERS = 4;
export const CREW_NAME_MAX = 20;
/** One new crew per player per this many turf-clock seconds. */
export const CREW_CREATE_COOLDOWN = 7 * DAY;
/** A player's first crew is immune to player crews this long. */
export const NEW_CREW_PROTECTION = DAY;
/** A crew none of whose members logged in or out for this long goes dormant (frees its name and, once turfless, its colour). */
export const CREW_INACTIVE = 14 * DAY;

/** Rate limits (real time, ms): code-less registrations per client IP, crew create/join per session, crew:info per session. */
export const REGISTER_MAX = 5;
export const REGISTER_WINDOW_MS = 10 * 60 * 1000;
export const CREW_ACTION_MAX = 5;
export const CREW_ACTION_WINDOW_MS = 60 * 1000;
export const CREW_INFO_EVERY_MS = 1000;

/** Invite codes: short, typable, no look-alikes (no 0/O, 1/I/L). */
export const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const INVITE_LENGTH = 6;

/** Crew palette and bot-gang roster live in shared (the client shows the same names and colours). */
export { BOT_GANGS, CREW_COLOURS } from '@mg/shared';

/** Territory (Task 4). */
export const GANG_PREFIX = 'gang:';
/** Each owned block pays its crew this much per turf hour. */
export const INCOME_PER_BLOCK_HOUR = 20;
/** A player's first crew gets this many adjacent blocks... */
export const STARTING_BLOCKS = 3;
/** ...at least this far (m, centroid to centroid) from any player crew's turf when possible. */
export const STARTING_MIN_DIST = 600;
/** Gang-vs-gang border flip about this often (±10 %). */
export const GANG_SHUFFLE_EVERY = 600;
/** Raids on an offline crew every random [min, max] seconds. */
export const RAID_MIN = 45 * 60;
export const RAID_MAX = 75 * 60;
/** Raid odds: base, minus per active hired defender on the block, floor. */
export const RAID_WIN = 0.35;
export const RAID_WIN_PER_HIRE = 0.1;
export const RAID_WIN_MIN = 0.05;
/** A crew loses at most this many blocks to raids per RAID_LOSS_WINDOW. */
export const RAID_MAX_LOSSES = 2;
export const RAID_LOSS_WINDOW = DAY;
/** A dormant crew's blocks all revert to bot gangs within this long, evenly spaced. */
export const DORMANT_DECAY = 48 * HOUR;
/** The raid log is trimmed of entries older than this once it is long. */
export const RAID_LOG_KEEP = 7 * DAY;
export const RAID_LOG_MAX = 1000;

/** Shop (Task 6): prices in $, drawn from the crew bank. */
export const SHOP_PRICES = { ammo: 150, vest: 400, defender: 600 } as const;
export const SHOP_AMMO = 24;
/** A hired block defender lasts this long (turf-clock seconds). */
export const HIRE_DURATION = DAY;
/** Buy messages per player per second. */
export const BUY_RATE = 5;
