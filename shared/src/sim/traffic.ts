import type { AiState, Car, MapData, World } from '../types';
import { nodePos, outEdges } from '../roadGraph';
import { missionCentre } from './missionArea';
import {
  AI_CAR_COUNT, AI_SPEED_OTHER, AI_SPEED_PRIMARY, AI_STOP_DIST, CAR_ACCEL, CAR_HEALTH, CAR_RADIUS,
  AI_CENTRE_RADIUS, AI_CENTRE_SHARE, SPAWN_MIN_DIST_FROM_PLAYERS,
} from '../constants';
import { newId } from './layout';

/** AI cars drive this far right of the road centre line, so oncoming cars do not face each other head-on. */
const LANE_OFFSET = 2;
/** Seconds between refill spawns while the AI count is below AI_CAR_COUNT. */
const REFILL_SECONDS = 10;
/** Half-angle of the "something ahead" cone. */
const CONE_COS = Math.cos(Math.PI / 6);
/** After waiting this long behind other AI cars only, an AI car drives on (breaks mutual blocks). */
const PATIENCE_SECONDS = 8;
/** An AI car blocked this long by a non-AI car (parked, wrecked) is removed so the refill replaces it. */
const STUCK_DESPAWN_SECONDS = 20;

const classCache = new WeakMap<MapData, Map<number, string>>();

function edgeClass(data: MapData, edgeId: number): string | undefined {
  let m = classCache.get(data);
  if (!m) {
    m = new Map(data.roads.edges.map((e) => [e.id, e.cls]));
    classCache.set(data, m);
  }
  return m.get(edgeId);
}

function edgeSpeed(data: MapData, edgeId: number): number {
  const cls = edgeClass(data, edgeId);
  return cls === 'primary' || cls === 'secondary' ? AI_SPEED_PRIMARY : AI_SPEED_OTHER;
}

/** Puts the car on its edge at distance `ai.s` from `from`, heading along the segment, in the right-hand lane. */
function place(w: World, car: Car, ai: AiState): number {
  const g = w.map.graph;
  const ia = g.idToIndex.get(ai.from);
  const ib = g.idToIndex.get(ai.to);
  if (ia === undefined || ib === undefined) throw new Error('unknown road node id');
  const ax = g.xs[ia] as number;
  const ay = g.ys[ia] as number;
  const bx = g.xs[ib] as number;
  const by = g.ys[ib] as number;
  const len = Math.hypot(bx - ax, by - ay);
  if (len < 1e-6) return 0;
  const ux = (bx - ax) / len;
  const uy = (by - ay) / len;
  const t = Math.min(ai.s, len);
  car.x = ax + ux * t - uy * LANE_OFFSET;
  car.y = ay + uy * t + ux * LANE_OFFSET;
  car.angle = Math.atan2(uy, ux);
  return len;
}

/** Picks the next edge from `ai.to`: any out edge except straight back, else the reverse edge ignoring oneway. */
function advance(w: World, ai: AiState): void {
  const g = w.map.graph;
  const here = ai.to;
  const options = outEdges(g, here).filter((e) => e.to !== ai.from);
  if (options.length > 0) {
    const e = w.rng.pick(options);
    ai.from = here;
    ai.to = e.to;
    ai.edgeId = e.edgeId;
  } else {
    const back = ai.from;
    ai.from = here;
    ai.to = back;
  }
  ai.s = 0;
}

type Block = 'none' | 'ai' | 'car' | 'player';

/** Whether anything (a car, or an on-foot player) is within AI_STOP_DIST in the +-30 degree cone ahead of `car`. */
function blockedAhead(w: World, car: Car): Block {
  const cx = Math.cos(car.angle);
  const cy = Math.sin(car.angle);
  const R = AI_STOP_DIST;
  const lim = R * R;
  const px = car.x;
  const py = car.y;
  let block: Block = 'none';
  for (const p of w.players.values()) {
    if (!p.alive || p.carId !== null) continue;
    const dx = p.x - px;
    const dy = p.y - py;
    if (dx > R || dx < -R || dy > R || dy < -R) continue;
    const d2 = dx * dx + dy * dy;
    if (d2 > lim) continue;
    if (d2 < 0.25 || dx * cx + dy * cy >= Math.sqrt(d2) * CONE_COS) return 'player';
  }
  for (const o of w.cars.values()) {
    if (o === car) continue;
    const dx = o.x - px;
    const dy = o.y - py;
    if (dx > R || dx < -R || dy > R || dy < -R) continue;
    const d2 = dx * dx + dy * dy;
    if (d2 > lim) continue;
    if (d2 >= 0.25 && dx * cx + dy * cy < Math.sqrt(d2) * CONE_COS) continue;
    if (o.ai === null) block = 'car';
    else if (block === 'none') block = 'ai';
  }
  return block;
}

function aiCount(w: World): number {
  let n = 0;
  for (const c of w.cars.values()) if (c.ai !== null) n++;
  return n;
}

/** Spawns one AI car at a random node away from players and other cars; false if none found. */
export function spawnAiCar(w: World): boolean {
  const g = w.map.graph;
  const centre = missionCentre(w);
  const near = g.ids.filter((id) => {
    const n = nodePos(g, id);
    return Math.hypot(n.x - centre.x, n.y - centre.y) <= AI_CENTRE_RADIUS;
  });
  for (let tries = 0; tries < 40; tries++) {
    const node = near.length > 0 && w.rng.next() < AI_CENTRE_SHARE ? w.rng.pick(near) : w.rng.pick(g.ids);
    const out = outEdges(g, node);
    if (out.length === 0) continue;
    const e = w.rng.pick(out);
    const ai: AiState = { from: node, to: e.to, edgeId: e.edgeId, s: 0, wait: 0, stuck: 0 };
    const id = newId(w, 'c');
    const car: Car = { id, x: 0, y: 0, angle: 0, speed: 0, health: CAR_HEALTH, driverId: null, ai, burning: false, burnT: 0 };
    const len = place(w, car, ai);
    ai.s = w.rng.next() * len;
    place(w, car, ai);
    let ok = true;
    for (const p of w.players.values()) {
      if (p.alive && Math.hypot(p.x - car.x, p.y - car.y) < SPAWN_MIN_DIST_FROM_PLAYERS) ok = false;
    }
    for (const c of w.cars.values()) if (Math.hypot(c.x - car.x, c.y - car.y) < 2 * CAR_RADIUS + 1) ok = false;
    if (!ok) continue;
    w.cars.set(id, car);
    return true;
  }
  return false;
}

/** Fills the initial AI population (used by createWorld/resetRound through layoutCars). */
export function spawnInitialTraffic(w: World): void {
  w.trafficRefillT = 0;
  for (let i = 0, n = 0; n < AI_CAR_COUNT && i < AI_CAR_COUNT * 3; i++) if (spawnAiCar(w)) n++;
}

/** Moves AI cars along the road graph, stopping for obstacles ahead, and tops the population up over time. */
export function stepTraffic(w: World, dt: number): void {
  for (const car of [...w.cars.values()]) {
    const ai = car.ai;
    if (ai === null || car.driverId !== null) continue;
    if (car.burning) {
      car.speed = 0;
      continue;
    }
    const block = blockedAhead(w, car);
    if (block === 'car') {
      ai.stuck += dt;
      if (ai.stuck > STUCK_DESPAWN_SECONDS) {
        w.cars.delete(car.id);
        continue;
      }
    } else {
      ai.stuck = 0;
    }
    if (block === 'none' || (block === 'ai' && ai.wait >= PATIENCE_SECONDS)) {
      const target = edgeSpeed(w.map.data, ai.edgeId);
      car.speed = Math.min(target, Math.max(0, car.speed) + CAR_ACCEL * dt);
      if (block === 'none') ai.wait = 0;
    } else {
      car.speed = 0;
      ai.wait += dt;
    }
    ai.s += car.speed * dt;
    let len = place(w, car, ai);
    // Arrived (zero-length edges pass straight through); keep the leftover distance.
    for (let hops = 0; ai.s >= len && hops < 4; hops++) {
      ai.s -= len;
      advance(w, ai);
      len = place(w, car, ai);
    }
  }

  if (aiCount(w) < AI_CAR_COUNT) {
    w.trafficRefillT += dt;
    if (w.trafficRefillT >= REFILL_SECONDS && spawnAiCar(w)) w.trafficRefillT = 0;
  } else {
    w.trafficRefillT = 0;
  }
}
