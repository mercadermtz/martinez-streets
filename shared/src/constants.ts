export const MAX_PLAYERS = 4;
/** Humans + bots in a round. */
export const ROUND_PARTICIPANTS = 6;
export const RESPAWN_SECONDS = 5;
export const MAX_DT = 0.1;
export const SIM_HZ = 30;
export const PATCH_MS = 50;

export const CAR_RADIUS = 2.0;
export const CAR_MAX_SPEED = 22;
export const CAR_REVERSE_SPEED = 6;
export const CAR_ACCEL = 8;
export const CAR_BRAKE = 16;
export const CAR_DRAG = 1.5;
export const CAR_TURN_RATE = 2.6;
export const CAR_BOUNCE = 0.3;

export const WALKER_RADIUS = 0.4;
export const WALK_SPEED = 4.5;
export const ENTER_RANGE = 3.0;

export const PLAYER_HEALTH = 100;
/** An armour vest adds this much max health until the wearer dies. */
export const ARMOR_HEALTH = 50;
export const CAR_HEALTH = 100;
export const FIST_DAMAGE = 10;
export const FIST_RANGE = 1.8;
export const FIST_COOLDOWN = 0.4;

export const PISTOL_DAMAGE = 25;
export const PISTOL_RANGE = 40;
/** Pistol rays vs an on-foot player use this radius (forgiving vs ~100 ms of interpolation delay), not WALKER_RADIUS. */
export const PISTOL_HIT_RADIUS_WALKER = 1.0;
export const PISTOL_COOLDOWN = 0.35;
export const PISTOL_AMMO_PER_PICKUP = 12;
export const PISTOL_PICKUP_COUNT = 12;
export const PICKUP_RESPAWN_SECONDS = 30;

export const RUNOVER_MIN_SPEED = 4;
export const RUNOVER_DAMAGE_PER_MPS = 4;
export const JACK_DAMAGE = 5;
export const CAR_CRASH_DAMAGE_PER_MPS = 1.5;
/** Wall contact below this speed (m/s) does no car damage. */
export const CRASH_MIN_SPEED = 5;
/** A given car damages a given pedestrian at most once per this many seconds. */
export const RUNOVER_COOLDOWN = 0.5;
/** A pedestrian within this distance of a pistol pickup collects it. */
export const PICKUP_RADIUS = 2;
export const BURN_SECONDS = 4;
export const EXPLOSION_RADIUS = 4;
export const EXPLOSION_DAMAGE = 50;

/** Every life starts with the pistol and this much ammo; pickups add PISTOL_AMMO_PER_PICKUP on top. */
export const START_AMMO = 24;
/** Missions, spawns and pistol pickups stay within this distance of the hot-zone centre. */
export const MISSION_RADIUS = 450;
export const DELIVERY_MIN_DIST = 150;
export const DELIVERY_MAX_DIST = 500;
export const DELIVERY_RADIUS = 6;
export const DROP_PICKUP_RADIUS = 3;
/** An offer not picked up within this many times its timeLimit expires and is replaced. */
export const OFFER_EXPIRY_FACTOR = 2;

export const PAYOUT_BASE = 100;
export const PAYOUT_PER_M = 0.5;
export const TIMER_BASE = 30;
export const TIMER_ASSUMED_SPEED = 12;
export const TIMER_SLACK = 1.5;

export const HOT_ZONE_RADIUS = 700;
export const AI_CAR_COUNT = 30;
export const PARKED_CAR_COUNT = 20;
export const AI_SPEED_PRIMARY = 14;
export const AI_SPEED_OTHER = 9;
export const AI_STOP_DIST = 6;
export const SPAWN_MIN_DIST_FROM_PLAYERS = 150;
/** This share of AI car spawns/refills lands within AI_CENTRE_RADIUS of the hot-zone centre. */
export const AI_CENTRE_SHARE = 0.7;
export const AI_CENTRE_RADIUS = 800;

export const SIDEWALK_MARGIN = 3;
/** Full road widths in meters by class. */
export const ROAD_WIDTH = { primary: 14, secondary: 14, tertiary: 9, residential: 9, service: 6 } as const;

/** Bot navigation (see sim/bots/nav.ts). */
export const BOT_MAX_SPEED_FACTOR = 0.85;
export const BOT_LOOKAHEAD_M = 12;
/** Bot brain (see sim/bots/brain.ts). Fairness: aim error per shot, reaction before the first shot, fire interval. */
export const BOT_AIM_ERROR_DEG = 8;
export const BOT_REACTION_S = 0.45;
export const BOT_FIRE_INTERVAL_S = 0.7;
/** A bot drops a human target after this many seconds in a row (unless attacked by them), for as long again. */
export const BOT_MAX_TARGET_S = 15;
/** No targeting a player within this many seconds of their (re)spawn. */
export const BOT_RESPAWN_GRACE_S = 3;
export const BOT_FIGHT_RANGE = 25;
export const BOT_CLOSE_RANGE = 10;
export const BOT_CHASE_RANGE = 120;
export const BOT_SCAVENGE_RANGE = 150;
/** On foot with a goal farther than this, look for a car within BOT_CAR_SEARCH. */
export const BOT_WALK_MAX = 60;
export const BOT_CAR_SEARCH = 120;
/** A bot-driven car brakes for any car or person within BOT_OBSTACLE_M in a +-BOT_OBSTACLE_CONE_DEG cone ahead; blocked by a non-human car for BOT_BLOCKED_S it backs off and replans. */
export const BOT_OBSTACLE_M = 8;
export const BOT_OBSTACLE_CONE_DEG = 30;
export const BOT_BLOCKED_S = 1.5;
/** Before a path turn sharper than BOT_CORNER_TURN_DEG a bot-driven car slows to BOT_CORNER_SPEED m/s. */
export const BOT_CORNER_SPEED = 8;
export const BOT_CORNER_TURN_DEG = 45;
/** A fight run-over needs no other car within this many metres of the line to the target. */
export const BOT_RUNOVER_CLEAR_M = 10;
/** After this many crashes on one goal a bot-driven car gives the goal up (it was driving into a wall). */
export const BOT_MAX_CRASHES = 1;
/** A bot-driven car within 2 car radii + BOT_CRAWL_MARGIN_M of another car brakes down to BOT_CRAWL_SPEED (under CRASH_MIN_SPEED). */
export const BOT_CRAWL_MARGIN_M = 2.5;
export const BOT_CRAWL_SPEED = 4;
/** Swerve around a parked/AI car: duration, and the speed above which it stops accelerating (strictly below RUNOVER_MIN_SPEED). */
export const BOT_SWERVE_S = 1.2;
export const BOT_SWERVE_SPEED = 3;
/** Bot-driven cars coast past this reverse speed (below CRASH_MIN_SPEED). */
export const BOT_REVERSE_MAX_SPEED = 4;
/** Held up this long by a human (car or walker) a bot backs off and wanders elsewhere for BOT_HUMAN_DETOUR_S; it never rams or jacks. */
export const BOT_HUMAN_BLOCK_S = 5;
export const BOT_HUMAN_DETOUR_S = 8;
/** A car starts its path at the nearest of the BOT_START_NODE_TRIES nodes within BOT_START_NODE_RANGE m that has no building between. */
export const BOT_START_NODE_RANGE = 60;
export const BOT_START_NODE_TRIES = 12;
/** Speed limit when the path target is off the nose (0.5-1.2 rad: x BOT_CORNER_SPEED; beyond: x BOT_CORNER_SPEED). */
export const BOT_TURN_SPEED_MID_FACTOR = 2;
export const BOT_TURN_SPEED_SLOW_FACTOR = 0.6;
export const BOT_THINK_S = 0.5;
export const BOT_REPLAN_S = 3;
/** An attacker counts as "attacked this bot" for this many seconds. */
export const BOT_ATTACK_MEMORY_S = 5;
/** Stuck: moved < BOT_STUCK_MIN_MOVE m over BOT_STUCK_S s while trying to move -> reverse for BOT_REVERSE_S s. */
export const BOT_STUCK_S = 1.5;
export const BOT_STUCK_MIN_MOVE = 1;
export const BOT_REVERSE_S = 0.8;
/** After this many stuck recoveries on one goal, the bot drops it and picks a new one. */
export const BOT_MAX_STUCKS = 3;

/** Takeover (sim/attacks.ts): hold ATTACK_HOLD_S s to win; fail after ATTACK_MAX_S s or ATTACK_ABANDON_S s with no attacker inside; each attacker death costs ATTACK_DEATH_PENALTY_S s. */
export const ATTACK_HOLD_S = 60;
export const ATTACK_MAX_S = 180;
export const ATTACK_ABANDON_S = 15;
export const ATTACK_DEATH_PENALTY_S = 10;
/** Bot defenders per attacked block before hires (the server adds one per active hire); a dead one is replaced every DEFENDER_RESPAWN_S s. */
export const DEFENDERS_BASE = 2;
export const DEFENDER_RESPAWN_S = 20;
/**
 * Bot-gang blocks are lighter, so one player can take one alone (the owner mostly plays solo with bots): this many
 * defenders, one back every GANG_DEFENDER_RESPAWN_S s. Player-crew blocks keep DEFENDERS_BASE + hires / DEFENDER_RESPAWN_S.
 * The server chooses per owner (TurfView.defenderCount / defenderRespawnS); the sim only uses what it is given.
 */
export const GANG_DEFENDERS = 1;
export const GANG_DEFENDER_RESPAWN_S = 30;
/**
 * A block's zone = the block plus the street around it up to this far from its outer ring (or a hole ring). Presence
 * (takeover, shop, HUD, gang hostility, defenders) uses the zone: the walkable ground is the street, so the polygon
 * alone is almost never stood in.
 */
export const ZONE_REACH_M = 12;
