import type { BlockIndex } from './turf/blockIndex';
import type { GameMap } from './gameMap';
import type { Rng } from './rng';

export type Vec = { x: number; y: number };
export type RoadClass = 'primary' | 'secondary' | 'tertiary' | 'residential' | 'service';

/** `real` = an OSM footprint; the rest are generated offline by tools/osm/fill.ts to fill the turf blocks. */
export type BuildingKind = 'real' | 'house' | 'terrace' | 'attached' | 'apartments' | 'shed';
/** A solid footprint (ground polygon, one winding not guaranteed) and its height in floors (3 m each). */
export interface MapBuilding {
  pts: Vec[];
  levels: number;
  kind: BuildingKind;
}

export interface MapData {
  /** 2: buildings are MapBuilding (real + generated); 1 was bare footprints. */
  version: 2;
  origin: { lat: number; lon: number };
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  boundary: Vec[];
  roads: {
    nodes: { id: number; x: number; y: number }[];
    edges: { id: number; a: number; b: number; oneway: boolean; cls: RoadClass; name?: string }[];
  };
  buildings: MapBuilding[];
  areas: { kind: 'green' | 'water'; poly: Vec[] }[];
  lines: { kind: 'rail' | 'motorway' | 'coast'; pts: Vec[] }[];
  labels: { name: string; x: number; y: number; angle: number }[];
  pois: { id: string; name: string; x: number; y: number; node: number }[];
  hotZone: { x: number; y: number; r: number };
}

/** use/start/take are monotonic press counters (take = T, start an attack on the block you stand in). */
export interface PlayerInput {
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
  fire: boolean;
  aim: number;
  use: number;
  start: number;
  take: number;
}

export type Phase = 'lobby' | 'countdown' | 'playing' | 'results';

export interface Place {
  x: number;
  y: number;
  name: string;
}
/**
 * Delivery offer: go to `pickup`, then bring the package to `dropoff` within `timeLimit` seconds of
 * pickup. Not picked up by `expiresAt` (w.time) it expires and a fresh offer replaces it.
 */
export interface Offer {
  id: string;
  pickup: Place;
  dropoff: Place;
  payout: number;
  timeLimit: number;
  expiresAt: number;
}
/** Carried package; `deadline` is in `w.time` seconds. */
export interface Package {
  offerId: string;
  dropoff: Place;
  payout: number;
  deadline: number;
}
/** Package lying on the ground. */
export interface Drop {
  id: string;
  x: number;
  y: number;
  pkg: Package;
}
/** Pistol pickup; available when `w.time >= availableAt`. */
export interface WeaponPickup {
  id: string;
  x: number;
  y: number;
  availableAt: number;
}
/** AI driver state. Non-null `Car.ai` = AI-driven: heading from node `from` to node `to` along `edgeId`. */
export interface AiState {
  from: number;
  to: number;
  edgeId: number;
  /** Metres travelled along the current edge. */
  s: number;
  /** Seconds spent stopped behind an obstacle. */
  wait: number;
  /** Seconds continuously blocked by a non-AI car (despawn after 20 s). */
  stuck: number;
}

export interface Player {
  id: string;
  name: string;
  x: number;
  y: number;
  angle: number;
  health: number;
  alive: boolean;
  respawnT: number;
  carId: string | null;
  cash: number;
  /** Wearing a vest: max health is PLAYER_HEALTH + ARMOR_HEALTH until death. */
  armor: boolean;
  hasPistol: boolean;
  ammo: number;
  fireCooldown: number;
  offer: Offer | null;
  carrying: Package | null;
  /** Last `use` / `start` press counter acted on. */
  lastUse: number;
  lastStart: number;
  /** Last `take` press counter acted on. */
  lastTake: number;
  /** Server-driven rival (sim/bots/brain.ts); false for humans. */
  bot: boolean;
  /** Human whose client is in the reconnection grace or sends stale input; set by the server, bots ignore them as targets. */
  away: boolean;
  /** `w.time` of this player's latest (re)spawn; bots hold fire for BOT_RESPAWN_GRACE_S after it. */
  spawnedAt: number;
  /** Set on block defender bots (`def:<blockId>:<n>`): they guard that block for its owner during an attack, and are not roaming participants. */
  defender?: { blockId: number; ownerId: string };
}

export interface Car {
  id: string;
  x: number;
  y: number;
  angle: number;
  speed: number;
  health: number;
  driverId: string | null;
  ai: AiState | null;
  burning: boolean;
  burnT: number;
}

/** Turf ownership as the sim sees it. Owner ids are crew ids or gang ids (`gang:grises`, `gang:puente`, `gang:rulos`). */
export interface TurfView {
  blocks: BlockIndex;
  owner: Map<number, string>;
  underAttack: Set<number>;
  /** playerId -> crew id (humans). */
  crewOf: Map<string, string>;
  /** playerId -> gang id (roaming bots). */
  gangOf: Map<string, string>;
  /** Whether crew `crewId` may start an attack on `blockId` now (server: Territory.isAttackable). */
  attackable(blockId: number, crewId: string): boolean;
  /** Bot defenders an attack on `blockId` gets, read once when the attack starts (server: 2 + active hires). */
  defenderCount(blockId: number): number;
  /** Seconds between defender respawns for an attack on `blockId`, read once at start; absent = DEFENDER_RESPAWN_S. */
  defenderRespawnS?(blockId: number): number;
}

/** A live takeover attempt on one block (sim/attacks.ts). Times are `w.time` seconds. */
export interface Attack {
  blockId: number;
  attackerCrew: string;
  /** Owner when the attack started; a different owner later cancels it. */
  ownerId: string;
  /** Seconds held, 0..ATTACK_HOLD_S. */
  progress: number;
  startedAt: number;
  lastAttackerInside: number;
  maxProgress: number;
  /** Bot defenders this attack keeps alive (respawned one per `respawnS`). */
  defenders: number;
  /** Seconds between defender respawns (TurfView.defenderRespawnS at start, else DEFENDER_RESPAWN_S). */
  respawnS: number;
  /** Seconds until the next defender respawn while fewer than `defenders` are alive. */
  respawnT: number;
}

export type TakeRefusal = 'dead' | 'noCrew' | 'notInBlock' | 'blockBusy' | 'crewBusy' | 'notAttackable';

export interface World {
  time: number;
  phase: Phase;
  phaseT: number;
  /** Null keeps the pre-turf behaviour (old tests, bot-sim). */
  turf: TurfView | null;
  map: GameMap;
  rng: Rng;
  nextId: number;
  players: Map<string, Player>;
  cars: Map<string, Car>;
  drops: Map<string, Drop>;
  pickups: Map<string, WeaponPickup>;
  /**
   * Effective input for the current tick, per player. A player has an entry only once a real
   * input from it has been seen; a missing input keeps the last counters with all buttons up.
   */
  inputs: Map<string, PlayerInput>;
  /** `${carId}:${playerId}` -> w.time until which that car may not run over that pedestrian again. */
  runoverCooldowns: Map<string, number>;
  /** Seconds since the AI population dropped below AI_CAR_COUNT (one refill spawn per 10 s). */
  trafficRefillT: number;
  /** Brain state per bot player id (sim/bots/brain.ts). */
  bots: Map<string, BotState>;
  /** Active attacks by block id (sim/attacks.ts). */
  attacks: Map<number, Attack>;
  /** Events of the previous tick, set at the end of `stepWorld` (bots read attacks from it). */
  lastEvents: GameEvent[];
}

export type BotGoal =
  | { kind: 'fight' | 'chase'; targetId: string }
  | { kind: 'deliver' | 'pickup' | 'scavenge'; to: Vec }
  | { kind: 'wheels'; carId: string }
  | { kind: 'wander'; to: Vec }
  /** Block defender: stay inside the block, fight attackers inside it. */
  | { kind: 'defend'; blockId: number };

export interface BotState {
  goal: BotGoal | null;
  path: Vec[] | null;
  idx: number;
  thinkT: number;
  replanT: number;
  /** Seconds spent targeting `targetId` (humans only count). */
  targetT: number;
  reactT: number;
  fireT: number;
  stuckT: number;
  lastPos: Vec;
  reverseT: number;
  lastAttackerId: string | null;
  lastAttackedAt: number;
  /** Monotonic `use` press counter sent in this bot's input. */
  use: number;
  /** Last fight/chase target (for the BOT_MAX_TARGET_S cap). */
  targetId: string | null;
  /** Human skipped as a target until `ignoreUntil` (cap reached, not attacking). */
  ignoreId: string | null;
  ignoreUntil: number;
  /** Stuck recoveries on the current goal; at BOT_MAX_STUCKS the goal is dropped. */
  stuckCount: number;
  /** Seconds a bot-driven car has been held up by something ahead. */
  blockedT: number;
  /** While > 0 the car swerves (`aroundSide`: +1 right, -1 left) past a parked/AI car instead of waiting. */
  aroundT: number;
  aroundSide: number;
  /** Health of the car seen last tick, and crashes taken on the current goal (a repeat crash drops the goal). */
  carHp: number;
  /** The car `carHp` belongs to (health is not compared across cars). */
  hpCarId: string | null;
  /** Seconds held up by a human car or walker. */
  humanBlockedT: number;
  crashes: number;
}

/** Later tasks extend this union. */
export type GameEvent =
  | { type: 'jacked'; carId: string; by: string; victimId: string | null }
  | { type: 'entered' | 'exited'; carId: string; playerId: string }
  | { type: 'pickedUp'; playerId: string; stolen: boolean; dropId?: string }
  | { type: 'delivered'; playerId: string; payout: number }
  | { type: 'expired'; playerId: string | null }
  | { type: 'dropped'; dropId: string; fromId: string }
  | { type: 'shot'; shooterId: string; from: Vec; to: Vec }
  | { type: 'punch'; attackerId: string; victimId: string | null }
  | { type: 'killed'; victimId: string; killerId: string | null; cause: 'fist' | 'pistol' | 'runover' | 'explosion' }
  | { type: 'carBurning' | 'carExploded'; carId: string; x: number; y: number }
  | { type: 'crash'; carId: string; x: number; y: number; speed: number }
  | { type: 'hit'; victimId: string; attackerId: string | null; x: number; y: number; cause: 'fist' | 'pistol' | 'runover' | 'explosion' }
  | { type: 'phase'; phase: Phase }
  | { type: 'roundEnded'; ranking: { id: string; name: string; cash: number }[] }
  | { type: 'attackStarted' | 'attackWon'; blockId: number; attackerCrew: string; ownerId: string }
  | { type: 'attackFailed'; blockId: number; attackerCrew: string; reason: 'zero' | 'timeout' | 'abandoned' | 'cancelled' }
  | { type: 'takeRefused'; playerId: string; reason: TakeRefusal };
