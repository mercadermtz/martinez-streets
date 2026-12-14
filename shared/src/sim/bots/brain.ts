import type { BotGoal, BotState, Car, Player, PlayerInput, Vec, World } from '../../types';
import type { GameMap } from '../../gameMap';
import { segmentHitsBuilding } from '../../collision';
import { nodePos } from '../../roadGraph';
import {
  BOT_AIM_ERROR_DEG, BOT_ATTACK_MEMORY_S, BOT_BLOCKED_S, BOT_HUMAN_BLOCK_S, BOT_HUMAN_DETOUR_S, BOT_REVERSE_MAX_SPEED, BOT_SWERVE_S, BOT_SWERVE_SPEED, BOT_CRAWL_MARGIN_M, BOT_CRAWL_SPEED, BOT_MAX_CRASHES, BOT_OBSTACLE_CONE_DEG, BOT_OBSTACLE_M, BOT_RUNOVER_CLEAR_M, BOT_CAR_SEARCH, BOT_CHASE_RANGE, BOT_CLOSE_RANGE, BOT_FIGHT_RANGE, BOT_FIRE_INTERVAL_S,
  BOT_MAX_STUCKS, BOT_MAX_TARGET_S, BOT_REACTION_S, BOT_REPLAN_S, BOT_RESPAWN_GRACE_S, BOT_REVERSE_S, BOT_SCAVENGE_RANGE, BOT_STUCK_MIN_MOVE,
  BOT_STUCK_S, BOT_THINK_S, BOT_WALK_MAX, CAR_BRAKE, CAR_RADIUS, ENTER_RANGE, FIST_RANGE, PISTOL_HIT_RADIUS_WALKER, RUNOVER_MIN_SPEED,
  WALKER_RADIUS,
} from '../../constants';
import { anchorsOf, zoneAt } from '../../turf/blockIndex';
import { inMissionArea } from '../missionArea';
import { capThrottle, carControl, clearLine, findPath, toInput, walkMove } from './nav';

export type { BotGoal, BotState };

/** A wander goal counts as reached within this distance; a car approach slows down inside APPROACH_M. */
const WANDER_REACHED_M = 12;
const APPROACH_M = 14;

const dist = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const bearing = (from: Vec, to: Vec): number => Math.atan2(to.y - from.y, to.x - from.x);

export function newBotState(at: Vec): BotState {
  return {
    goal: null, path: null, idx: 0, thinkT: 0, replanT: 0, targetT: 0, reactT: 0, fireT: 0, stuckT: 0,
    lastPos: { x: at.x, y: at.y }, reverseT: 0, lastAttackerId: null, lastAttackedAt: -1e9, use: 0,
    targetId: null, ignoreId: null, ignoreUntil: 0, stuckCount: 0, blockedT: 0, aroundT: 0, aroundSide: 1, carHp: 0, hpCarId: null, humanBlockedT: 0, crashes: 0,
  };
}

function idle(p: Player): PlayerInput {
  return { up: false, down: false, left: false, right: false, fire: false, aim: p.angle, use: 0, start: 0, take: 0 };
}

/** True when a car driven by a human is within ENTER_RANGE + 1 m (it could be the one a press takes by the time it is processed). */
function humanCarNear(w: World, p: Player): boolean {
  for (const c of w.cars.values()) {
    const d = c.driverId === null ? undefined : w.players.get(c.driverId);
    if (d && !d.bot && dist(c, p) <= ENTER_RANGE + 1) return true;
  }
  return false;
}

/** Presses `use`, unless no input from this bot was applied yet (the first one only adopts counters). */
function press(w: World, s: BotState, p: Player): void {
  if (w.inputs.has(p.id)) s.use++;
}

// ---- attacks --------------------------------------------------------------------------------

function attacked(w: World, s: BotState, id: string): boolean {
  return s.lastAttackerId === id && w.time - s.lastAttackedAt <= BOT_ATTACK_MEMORY_S;
}

/** Records who hurt this bot last tick (shot, punch, jack, run-over). A jack forces a rethink. */
function recordAttacks(w: World, s: BotState, p: Player): void {
  const hit = (by: string | null): void => {
    if (by === null || by === p.id) return;
    s.lastAttackerId = by;
    s.lastAttackedAt = w.time;
  };
  const r = (p.carId !== null ? CAR_RADIUS : PISTOL_HIT_RADIUS_WALKER) + 0.5;
  for (const e of w.lastEvents) {
    if (e.type === 'shot' && dist(e.to, p) <= r) hit(e.shooterId);
    else if (e.type === 'punch' && e.victimId === p.id) hit(e.attackerId);
    else if (e.type === 'jacked' && e.victimId === p.id) {
      hit(e.by);
      s.thinkT = 0;
      s.path = null;
    }
  }
  if (p.carId !== null) return;
  for (const c of w.cars.values()) {
    if (c.driverId !== null && Math.abs(c.speed) >= RUNOVER_MIN_SPEED && dist(c, p) <= CAR_RADIUS + WALKER_RADIUS + 0.5) hit(c.driverId);
  }
}

// ---- goal selection -------------------------------------------------------------------------

function targetable(w: World, s: BotState, p: Player, o: Player): boolean {
  if (o.id === p.id || !o.alive || o.away || w.time - o.spawnedAt < BOT_RESPAWN_GRACE_S) return false;
  // Block defenders are left alone by roaming bots unless they hurt this bot.
  if (o.defender && !attacked(w, s, o.id)) return false;
  if (o.id === s.ignoreId && w.time < s.ignoreUntil && !attacked(w, s, o.id)) return false;
  return turfHostile(w, s, p, o);
}

/**
 * With turf on, a gang bot is hostile to a human only inside its gang's blocks (their zones: the block or its curb), while the human carries a package,
 * or within BOT_ATTACK_MEMORY_S of being shot by them. Other bots and gangless bots are unrestricted.
 */
function turfHostile(w: World, s: BotState, p: Player, o: Player): boolean {
  const t = w.turf;
  const gang = t?.gangOf.get(p.id);
  if (!t || !gang || o.bot) return true;
  if (o.carrying !== null || attacked(w, s, o.id)) return true;
  const b = zoneAt(t.blocks, o);
  return b !== null && t.owner.get(b) === gang;
}

function canFight(w: World, s: BotState, p: Player, o: Player): boolean {
  const d = dist(p, o);
  if (!targetable(w, s, p, o) || d > BOT_FIGHT_RANGE || segmentHitsBuilding(w.map.collision, p, o)) return false;
  return o.carrying !== null || attacked(w, s, o.id) || d <= BOT_CLOSE_RANGE;
}

function nearestPlayer(w: World, p: Player, ok: (o: Player) => boolean): Player | null {
  let best: Player | null = null;
  let bd = Infinity;
  for (const o of w.players.values()) {
    const d = dist(p, o);
    if (d < bd && ok(o)) { bd = d; best = o; }
  }
  return best;
}

/** Nearest car within BOT_CAR_SEARCH that is free to take: parked or AI-driven (never a driven car). */
function pickCar(w: World, p: Player): Car | null {
  let best: Car | null = null;
  let bd = BOT_CAR_SEARCH;
  for (const c of w.cars.values()) {
    const d = dist(c, p);
    if (!c.burning && c.driverId === null && d <= bd) { bd = d; best = c; }
  }
  return best;
}

const wanderNodes = new WeakMap<GameMap, number[]>();

/** A random road node inside the mission area (any node if none is); the node list is cached per map. */
function wanderGoal(w: World): BotGoal | null {
  const g = w.map.graph;
  let ids = wanderNodes.get(w.map);
  if (!ids) {
    const inside = g.ids.filter((n) => inMissionArea(w, nodePos(g, n)));
    ids = inside.length > 0 ? inside : g.ids;
    wanderNodes.set(w.map, ids);
  }
  if (ids.length === 0) return null;
  return { kind: 'wander', to: nodePos(g, w.rng.pick(ids)) };
}

function goalDest(w: World, goal: BotGoal): Vec | null {
  if ('targetId' in goal) return w.players.get(goal.targetId) ?? null;
  if (goal.kind === 'wheels') return w.cars.get(goal.carId) ?? null;
  if (goal.kind === 'defend') return null;
  return goal.to;
}

const same = (a: Vec, b: Vec): boolean => dist(a, b) < 1e-6;

/** False when the goal went stale (target died, package lost, car taken, ...) and needs a rethink now. */
function goalValid(w: World, s: BotState, p: Player): boolean {
  const g = s.goal;
  if (!g) return false;
  if (g.kind === 'wander') return dist(p, g.to) > WANDER_REACHED_M;
  if (w.phase !== 'playing') return false;
  switch (g.kind) {
    case 'fight': {
      const o = w.players.get(g.targetId);
      return !!o && canFight(w, s, p, o);
    }
    case 'chase': {
      const o = w.players.get(g.targetId);
      return !!o && targetable(w, s, p, o) && o.carrying !== null && p.carrying === null;
    }
    case 'deliver': return p.carrying !== null && same(p.carrying.dropoff, g.to);
    case 'pickup': return p.carrying === null && p.offer !== null && same(p.offer.pickup, g.to);
    case 'scavenge': return p.carrying === null && [...w.drops.values()].some((d) => same(d, g.to));
    case 'wheels': {
      const c = w.cars.get(g.carId);
      return p.carId === null && !!c && !c.burning && c.driverId === null;
    }
    case 'defend': return false; // only defender bots hold it, and they never go through think()
  }
}

/** Priority: fight, chase, deliver, scavenge, pickup, wander; then wheels when on foot and far. */
function choose(w: World, s: BotState, p: Player): BotGoal | null {
  let goal: BotGoal | null = null;
  if (w.phase === 'playing') {
    const f = nearestPlayer(w, p, (o) => canFight(w, s, p, o));
    const c = p.carrying ? null : nearestPlayer(w, p, (o) => o.carrying !== null && dist(p, o) <= BOT_CHASE_RANGE && targetable(w, s, p, o));
    if (f) return { kind: 'fight', targetId: f.id };
    if (c) goal = { kind: 'chase', targetId: c.id };
    else if (p.carrying) goal = { kind: 'deliver', to: p.carrying.dropoff };
    else {
      let drop: Vec | null = null;
      for (const d of w.drops.values()) if (dist(p, d) <= BOT_SCAVENGE_RANGE && (!drop || dist(p, d) < dist(p, drop))) drop = d;
      if (drop) goal = { kind: 'scavenge', to: { x: drop.x, y: drop.y } };
      else if (p.offer) goal = { kind: 'pickup', to: p.offer.pickup };
    }
  }
  if (!goal) goal = s.goal?.kind === 'wander' && goalValid(w, s, p) ? s.goal : wanderGoal(w);
  const dest = goal && goalDest(w, goal);
  // Outside 'playing' bots only wander, on foot or in the car they are already in.
  if (dest && w.phase === 'playing' && p.carId === null && dist(p, dest) > BOT_WALK_MAX) {
    const car = pickCar(w, p);
    if (car) goal = { kind: 'wheels', carId: car.id };
  }
  return goal;
}

const key = (g: BotGoal | null): string =>
  !g ? '' : g.kind === 'defend' ? `defend:${g.blockId}` : 'targetId' in g ? `${g.kind}:${g.targetId}` : 'carId' in g ? `${g.kind}:${g.carId}` : `${g.kind}:${g.to.x},${g.to.y}`;

function think(w: World, s: BotState, p: Player): void {
  const goal = choose(w, s, p);
  const tid = goal && 'targetId' in goal ? goal.targetId : null;
  if (tid !== null && tid !== s.targetId) {
    s.targetId = tid;
    s.targetT = 0;
  }
  if (goal?.kind === 'fight' && key(goal) !== key(s.goal)) s.reactT = BOT_REACTION_S;
  if (key(goal) !== key(s.goal)) {
    s.path = null;
    s.stuckCount = 0;
    s.crashes = 0;
  }
  s.goal = goal;
  s.thinkT = BOT_THINK_S;
}

/** Counts time on a human target; past BOT_MAX_TARGET_S (and not attacked by them) that human is skipped as long again. */
function capTarget(w: World, s: BotState, dt: number): void {
  if (s.ignoreId !== null && w.time >= s.ignoreUntil) s.ignoreId = null;
  const g = s.goal;
  if (!g || !('targetId' in g)) return;
  const o = w.players.get(g.targetId);
  if (!o || o.bot) return;
  s.targetT += dt;
  if (s.targetT > BOT_MAX_TARGET_S && !attacked(w, s, o.id)) {
    s.ignoreId = o.id;
    s.ignoreUntil = w.time + BOT_MAX_TARGET_S;
    s.targetT = 0;
    s.targetId = null;
    s.thinkT = 0;
  }
}

// ---- actions --------------------------------------------------------------------------------

/** Nearest non-burning car within ENTER_RANGE: the one a `use` press would take (mirrors vehicles.ts). */
function carUnderUse(w: World, p: Player): Car | null {
  let best: Car | null = null;
  let bd = ENTER_RANGE;
  for (const c of w.cars.values()) {
    const d = dist(c, p);
    if (!c.burning && d <= bd) { bd = d; best = c; }
  }
  return best;
}

/** Run-over is only worth it on open road: no other car within BOT_RUNOVER_CLEAR_M of the line to `o`, no wall on it. */
export function openRoad(w: World, car: Car, o: Vec): boolean {
  const dx = o.x - car.x, dy = o.y - car.y;
  const len2 = dx * dx + dy * dy;
  for (const c of w.cars.values()) {
    if (c.id === car.id) continue;
    const t = len2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((c.x - car.x) * dx + (c.y - car.y) * dy) / len2));
    if (Math.hypot(car.x + dx * t - c.x, car.y + dy * t - c.y) <= BOT_RUNOVER_CLEAR_M) return false;
  }
  return clearLine(w.map.collision, car, o);
}

/** True when another car is within 2 car radii plus BOT_CRAWL_MARGIN_M of `car` (any direction). */
function carBeside(w: World, car: Car): boolean {
  const lim = 2 * CAR_RADIUS + BOT_CRAWL_MARGIN_M;
  for (const o of w.cars.values()) if (o.id !== car.id && Math.hypot(o.x - car.x, o.y - car.y) <= lim) return true;
  return false;
}

export interface Obstacle {
  /** Nearest car in the cone. */
  cars: Car | null;
  /** Any car or on-foot person in the cone. */
  any: boolean;
  /** An on-foot person (anyone, bot or human) in the cone. */
  walker: boolean;
  /** The nearest thing in the cone is a human (their car, or the human on foot). */
  human: boolean;
  /** Swerve direction away from the nearest car (+1 right, -1 left). */
  side: number;
}

/** Nearest car or on-foot person within BOT_OBSTACLE_M (+ braking distance) in the +-BOT_OBSTACLE_CONE_DEG cone ahead of `car` (never its own driver). */
export function obstacleAhead(w: World, car: Car, driverId: string): Obstacle {
  const cos = Math.cos(car.angle), sin = Math.sin(car.angle);
  const coneCos = Math.cos((BOT_OBSTACLE_CONE_DEG * Math.PI) / 180);
  // Fast cars need more room to stop: add the braking distance (at CAR_BRAKE) to BOT_OBSTACLE_M.
  const reach = BOT_OBSTACLE_M + (car.speed > 0 ? (car.speed * car.speed) / (2 * CAR_BRAKE) : 0);
  const r: Obstacle = { cars: null, any: false, walker: false, human: false, side: 1 };
  let carD = Infinity;
  let nearD = Infinity;
  /** Distance when (x, y) is in the cone, else null. */
  const inCone = (x: number, y: number): number | null => {
    const dx = x - car.x, dy = y - car.y;
    const d = Math.hypot(dx, dy);
    if (d > reach) return null;
    if (d > 0.5 && dx * cos + dy * sin < d * coneCos) return null;
    return d;
  };
  // Obstacle on the right (cross > 0) -> swerve left.
  const sideOf = (x: number, y: number): number => ((x - car.x) * -sin + (y - car.y) * cos >= 0 ? -1 : 1);
  for (const o of w.cars.values()) {
    if (o.id === car.id) continue;
    const d = inCone(o.x, o.y);
    if (d === null) continue;
    r.any = true;
    if (d < carD) {
      carD = d;
      r.cars = o;
      r.side = sideOf(o.x, o.y);
    }
    if (d < nearD) {
      nearD = d;
      const dr = o.driverId === null ? undefined : w.players.get(o.driverId);
      r.human = !!dr && !dr.bot;
    }
  }
  for (const o of w.players.values()) {
    if (o.id === driverId || !o.alive || o.carId !== null) continue;
    const d = inCone(o.x, o.y);
    if (d === null) continue;
    r.any = true;
    r.walker = true;
    if (r.cars === null) r.side = sideOf(o.x, o.y);
    if (d < nearD) {
      nearD = d;
      r.human = !o.bot;
    }
  }
  return r;
}

/** `jack` false: never press `use` (defenders stay on foot). */
function fight(w: World, s: BotState, p: Player, o: Player, dt: number, jack = true): PlayerInput {
  const d = dist(p, o);
  const b = bearing(p, o);
  const car = p.carId === null ? undefined : w.cars.get(p.carId);
  if (car) {
    const err = wrap(b - car.angle);
    // Run-over: an on-foot target ahead.
    if (o.carId === null && Math.abs(err) < Math.PI / 4 && openRoad(w, car, o)) {
      return toInput({ throttle: capThrottle(car.speed, 1), steer: Math.max(-1, Math.min(1, err * 2)) }, p.angle);
    }
    press(w, s, p);
    return idle(p);
  }
  const inp = idle(p);
  inp.aim = b;
  // Pull the target out of its car when standing at the door.
  if (jack && o.carId !== null && d <= ENTER_RANGE && carUnderUse(w, p)?.id === o.carId) press(w, s, p);
  const armed = p.hasPistol && p.ammo > 0;
  if (!armed && d > FIST_RANGE) return { ...toInput(walkMove(p, [{ x: o.x, y: o.y }], 0, w.map.collision), b) };
  if (s.reactT <= 0 && s.fireT <= 0 && p.fireCooldown - dt <= 0) {
    const err = ((w.rng.next() * 2 - 1) * BOT_AIM_ERROR_DEG * Math.PI) / 180;
    inp.aim = b + err;
    inp.fire = true;
    s.fireT = BOT_FIRE_INTERVAL_S;
  }
  return inp;
}

/** Slow, steered final approach to a stop point (pickup, dropoff, drop) so the car ends inside the radius. */
function approach(car: Car, to: Vec): { throttle: number; steer: number } {
  const err = wrap(bearing(car, to) - car.angle);
  const steer = Math.max(-1, Math.min(1, err * 2));
  if (car.speed > 5) return { throttle: -1, steer };
  return { throttle: capThrottle(car.speed, car.speed < 3 ? 1 : 0), steer };
}

function travel(w: World, s: BotState, p: Player, goal: BotGoal, dt: number): PlayerInput {
  const dest = goalDest(w, goal);
  const car = p.carId === null ? undefined : w.cars.get(p.carId);
  if (!dest || (goal.kind === 'wheels' && car)) {
    s.thinkT = 0;
    return idle(p);
  }
  if (goal.kind === 'wheels' && dist(p, dest) <= ENTER_RANGE) {
    // A human car this close could move under the press before it is processed: wait for it to pass.
    if (!humanCarNear(w, p) && carUnderUse(w, p)?.id === goal.carId) press(w, s, p);
    return idle(p);
  }
  // A car keeps its path to a fixed destination: re-planning mid-road restarts the path at the next node and cuts the corner.
  if (!s.path || (s.replanT <= 0 && (!car || goal.kind === 'chase'))) {
    s.path = findPath(w.map.graph, p, dest, car === undefined, car ? w.map.collision : undefined);
    s.idx = 0;
    s.replanT = BOT_REPLAN_S;
    if (!s.path) {
      s.goal = null;
      s.thinkT = 0;
      return idle(p);
    }
    // Skip nodes already passed: the bot is nearer the next point than that node is.
    while (s.idx < s.path.length - 1 && dist(p, s.path[s.idx + 1]!) < dist(s.path[s.idx]!, s.path[s.idx + 1]!) && clearLine(w.map.collision, p, s.path[s.idx + 1]!)) s.idx++;
  }
  if (car) {
    const stop = goal.kind === 'deliver' || goal.kind === 'pickup' || goal.kind === 'scavenge';
    if (stop && dist(car, dest) < APPROACH_M) return toInput(approach(car, dest), p.angle);
    // A crash (health drop, same car): back off and re-plan; the same goal crashing again means it leads into a wall, so drop it.
    // Only crash-speed contact lowers a car's health (gunfire does not), so any drop here is a crash.
    if (s.hpCarId === car.id && car.health < s.carHp - 1e-6) {
      s.reverseT = BOT_REVERSE_S;
      s.path = null;
      if (++s.crashes >= BOT_MAX_CRASHES) {
        s.crashes = 0;
        s.goal = null;
        s.thinkT = 0;
      }
      s.carHp = car.health;
      return idle(p);
    }
    s.hpCarId = car.id;
    s.carHp = car.health;
    const c = carControl(car, s.path, s.idx);
    s.idx = c.idx;
    // The people check stays on during a swerve: a walker in the cone always means brake.
    const ob = obstacleAhead(w, car, p.id);
    if (ob.walker) {
      s.aroundT = 0;
      s.blockedT += dt;
    } else if (s.aroundT > 0) {
      s.aroundT -= dt;
      // Crawl strictly below RUNOVER_MIN_SPEED and CRASH_MIN_SPEED so a scrape costs nothing.
      return toInput({ throttle: car.speed < BOT_SWERVE_SPEED ? 0.5 : 0, steer: s.aroundSide * 0.8 }, p.angle);
    }
    if (!ob.any) {
      s.blockedT = 0;
      s.humanBlockedT = 0;
      // Beside another car (parked at the curb, in a pocket) crawl: a scrape below CRASH_MIN_SPEED costs nothing.
      if (car.speed > BOT_CRAWL_SPEED && carBeside(w, car)) return toInput({ throttle: -0.5, steer: c.steer }, p.angle);
      return toInput(c, p.angle);
    }
    // Something is within reach ahead: brake (never push). A parked/AI/bot car holding us up for BOT_BLOCKED_S is swerved around;
    // a human holding us up for BOT_HUMAN_BLOCK_S makes the bot back off and go elsewhere (it never rams or jacks a human).
    if (!ob.walker) s.blockedT += dt;
    if (ob.human) s.humanBlockedT += dt;
    else s.humanBlockedT = 0;
    if (s.humanBlockedT >= BOT_HUMAN_BLOCK_S) {
      s.humanBlockedT = 0;
      s.blockedT = 0;
      s.reverseT = BOT_REVERSE_S;
      s.path = null;
      const g = wanderGoal(w);
      if (g) {
        s.goal = g;
        s.thinkT = BOT_HUMAN_DETOUR_S;
      }
      return idle(p);
    }
    if (s.blockedT >= BOT_BLOCKED_S && ob.cars && !ob.human && !ob.walker) {
      s.blockedT = 0;
      s.aroundT = BOT_SWERVE_S;
      s.aroundSide = ob.side;
    }
    return toInput({ throttle: car.speed > 0.5 ? -1 : 0, steer: c.steer }, p.angle);
  }
  s.hpCarId = null;
  const m = walkMove(p, s.path, s.idx, w.map.collision);
  s.idx = m.idx;
  const moving = m.move.x !== 0 || m.move.y !== 0;
  return toInput(m, moving ? Math.atan2(m.move.y, m.move.x) : p.angle);
}

/** Stuck: moved < BOT_STUCK_MIN_MOVE in BOT_STUCK_S while trying to move -> reverse with full steer, then replan. */
function unstick(w: World, s: BotState, p: Player, inp: PlayerInput, dt: number): PlayerInput {
  const inCar = p.carId !== null;
  if (s.reverseT > 0) {
    s.reverseT -= dt;
    if (s.reverseT <= 0) {
      s.reverseT = 0;
      s.path = null;
      s.stuckT = 0;
      s.lastPos = { x: p.x, y: p.y };
      // Same goal keeps getting stuck: drop it and pick another.
      if (++s.stuckCount >= BOT_MAX_STUCKS) {
        s.goal = null;
        s.stuckCount = 0;
        s.thinkT = 0;
      }
    }
    // Reversing faster than CRASH_MIN_SPEED into whatever is behind would wreck the car: coast past BOT_REVERSE_MAX_SPEED.
    if (inCar) return toInput({ throttle: (w.cars.get(p.carId!)?.speed ?? 0) < -BOT_REVERSE_MAX_SPEED ? 0 : -1, steer: 1 }, p.angle);
    return toInput({ move: { x: -Math.cos(p.angle), y: -Math.sin(p.angle) } }, p.angle);
  }
  const trying = inCar ? inp.up || inp.down : inp.up || inp.down || inp.left || inp.right;
  if (!trying) {
    s.stuckT = 0;
    s.lastPos = { x: p.x, y: p.y };
    return inp;
  }
  s.stuckT += dt;
  if (s.stuckT >= BOT_STUCK_S) {
    if (dist(p, s.lastPos) < BOT_STUCK_MIN_MOVE) s.reverseT = BOT_REVERSE_S;
    s.stuckT = 0;
    s.lastPos = { x: p.x, y: p.y };
  }
  return inp;
}

// ---- block defenders ------------------------------------------------------------------------

/** Nearest player in the defended block's zone worth fighting: an attacking-crew human, or anyone who just hurt this bot. */
function intruder(w: World, s: BotState, p: Player, blockId: number): Player | null {
  const t = w.turf;
  if (!t) return null;
  const crew = w.attacks.get(blockId)?.attackerCrew;
  return nearestPlayer(w, p, (o) => {
    if (o.id === p.id || !o.alive || o.away || o.defender?.blockId === blockId || w.time - o.spawnedAt < BOT_RESPAWN_GRACE_S) return false;
    const hostile = attacked(w, s, o.id) || (!o.bot && crew !== undefined && t.crewOf.get(o.id) === crew);
    return hostile && zoneAt(t.blocks, o) === blockId;
  });
}

/**
 * Defender brain: on foot, in its block's zone. Fights the nearest intruder in the zone (same aim error, reaction
 * and fire interval as roaming bots), walks back to the nearest anchor when pushed out, otherwise stands guard. Ignores everything outside.
 */
function defend(w: World, s: BotState, p: Player, blockId: number, dt: number): PlayerInput {
  const t = w.turf;
  const b = t?.blocks.byId.get(blockId);
  if (!t || !b) return idle(p);
  const cur = s.goal?.kind === 'fight' ? w.players.get(s.goal.targetId) : undefined;
  const lost = s.goal?.kind === 'fight' && (!cur || !cur.alive || cur.away || zoneAt(t.blocks, cur) !== blockId);
  if (s.thinkT <= 0 || lost) {
    const o = intruder(w, s, p, blockId);
    const goal: BotGoal = o ? { kind: 'fight', targetId: o.id } : { kind: 'defend', blockId };
    if (key(goal) !== key(s.goal)) {
      if (goal.kind === 'fight') s.reactT = BOT_REACTION_S;
      s.path = null;
      s.replanT = 0; // a new target may plan at once
    }
    s.goal = goal;
    s.thinkT = BOT_THINK_S;
  }
  const g = s.goal;
  const o = g?.kind === 'fight' ? w.players.get(g.targetId) : undefined;
  if (o) {
    if (dist(p, o) <= BOT_FIGHT_RANGE && !segmentHitsBuilding(w.map.collision, p, o)) return fight(w, s, p, o, dt, false);
    const m = defenderWalk(w, s, p, o);
    return toInput(m, Math.atan2(m.move.y, m.move.x));
  }
  if (zoneAt(t.blocks, p) !== blockId) {
    // back to the nearest anchor: standable by construction (the interior point is usually built over)
    let to = b.interiorPoint;
    let bd = Infinity;
    for (const a of anchorsOf(b)) {
      const d = dist(p, a);
      if (d < bd) { bd = d; to = a; }
    }
    const m = defenderWalk(w, s, p, to);
    return toInput(m, p.angle);
  }
  s.path = null;
  return idle(p);
}

/** A defender keeps its street path until the target has moved this far from the path's end. */
const DEFENDER_REPLAN_MOVE_M = 5;

/**
 * A defender's on-foot move towards `to`: straight while the line is clear, else along the streets (on-foot road
 * graph path, replanned every BOT_REPLAN_S): anchors and intruders sit on the curb, often round a corner of buildings.
 */
function defenderWalk(w: World, s: BotState, p: Player, to: Vec): { move: Vec; idx: number } {
  const ci = w.map.collision;
  if (dist(p, to) <= BOT_WALK_MAX && clearLine(ci, p, to)) {
    s.path = null;
    return walkMove(p, [{ x: to.x, y: to.y }], 0, ci);
  }
  const end = s.path?.[s.path.length - 1];
  // No path (none planned yet, or findPath failed): plan when replanT allows, so a failing A* runs at most every BOT_REPLAN_S.
  if (s.replanT <= 0 && (!s.path || !end || dist(end, to) > DEFENDER_REPLAN_MOVE_M)) {
    s.path = findPath(w.map.graph, p, to, true, ci);
    s.idx = 0;
    s.replanT = BOT_REPLAN_S;
    // Skip nodes already passed (as travel does): a fresh path starts at the nearest node, which may lie behind.
    while (s.path && s.idx < s.path.length - 1 && dist(p, s.path[s.idx + 1]!) < dist(s.path[s.idx]!, s.path[s.idx + 1]!) && clearLine(ci, p, s.path[s.idx + 1]!)) s.idx++;
  }
  if (!s.path) return walkMove(p, [{ x: to.x, y: to.y }], 0, ci);
  const m = walkMove(p, s.path, s.idx, ci);
  s.idx = m.idx;
  return m;
}

/**
 * This tick's input for bot `botId` (state created on first use). Re-evaluates the goal every
 * BOT_THINK_S or as soon as it goes stale; steers every tick. Never presses `start`; random only via `w.rng`.
 */
export function botInput(w: World, botId: string, dt: number): PlayerInput {
  const p = w.players.get(botId);
  if (!p) return { up: false, down: false, left: false, right: false, fire: false, aim: 0, use: 0, start: 0, take: 0 };
  let s = w.bots.get(botId);
  if (!s) {
    s = newBotState(p);
    w.bots.set(botId, s);
  }
  let inp: PlayerInput;
  if (!p.alive) {
    s.goal = null;
    s.path = null;
    s.thinkT = 0;
    s.reverseT = 0;
    s.stuckT = 0;
    inp = idle(p);
  } else {
    recordAttacks(w, s, p);
    s.thinkT -= dt;
    s.replanT -= dt;
    s.reactT -= dt;
    s.fireT -= dt;
    if (p.defender) inp = defend(w, s, p, p.defender.blockId, dt);
    else {
      capTarget(w, s, dt);
      if (s.thinkT <= 0 || !goalValid(w, s, p)) think(w, s, p);
      const goal = s.goal;
      const target = goal?.kind === 'fight' ? w.players.get(goal.targetId) : undefined;
      inp = !goal ? idle(p) : target ? fight(w, s, p, target, dt) : travel(w, s, p, goal, dt);
    }
    inp = unstick(w, s, p, inp, dt);
  }
  return { ...inp, use: s.use, start: 0, take: 0 };
}
