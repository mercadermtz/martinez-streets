import type { Drop, GameEvent, Offer, Place, Player, Vec, World } from '../types';
import type { GameMap } from '../gameMap';
import type { CollisionIndex } from '../collision';
import { nearestNode, nodePos } from '../roadGraph';
import {
  DELIVERY_MAX_DIST, DELIVERY_MIN_DIST, DELIVERY_RADIUS, DROP_PICKUP_RADIUS, MISSION_RADIUS,
  OFFER_EXPIRY_FACTOR, PAYOUT_BASE, PAYOUT_PER_M, TIMER_ASSUMED_SPEED, TIMER_BASE, TIMER_SLACK, WALKER_RADIUS,
} from '../constants';
import { newId } from './layout';
import { findFreeSpot } from './spawn';
import { inMissionArea } from './missionArea';

/** Even-odd scanline fill of `poly` at raster cell centres; sets mask cells to `v`. */
function fillPoly(ci: CollisionIndex, m: Uint8Array, poly: Vec[], v: number): void {
  const { rw, rh, rx0, ry0 } = ci;
  if (poly.length < 3) return;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of poly) { if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }
  const y0 = Math.max(0, Math.floor(minY - ry0));
  const y1 = Math.min(rh - 1, Math.ceil(maxY - ry0));
  const xs: number[] = [];
  for (let y = y0; y <= y1; y++) {
    const py = ry0 + y + 0.5;
    xs.length = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const p = poly[i]!;
      const q = poly[j]!;
      if (p.y > py !== q.y > py) xs.push(((q.x - p.x) * (py - p.y)) / (q.y - p.y) + p.x);
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.max(0, Math.ceil(xs[k]! - rx0 - 0.5));
      const xb = Math.min(rw - 1, Math.floor(xs[k + 1]! - rx0 - 0.5));
      for (let x = xa; x <= xb; x++) m[y * rw + x] = v;
    }
  }
}

/**
 * 1 = a walker can stand at this cell centre: off-road raster clear, inside the boundary, not
 * inside a building (several POIs snap to service roads under a building, e.g. a fuel-station canopy).
 */
function walkableMask(ci: CollisionIndex): Uint8Array {
  const r = ci.raster!;
  const m = new Uint8Array(ci.rw * ci.rh);
  fillPoly(ci, m, ci.data.boundary, 1);
  for (let i = 0; i < m.length; i++) if (r[i] === 1) m[i] = 0;
  for (const b of ci.data.buildings) fillPoly(ci, m, b.pts, 0);
  return m;
}

/**
 * Walkable raster cells (see walkableMask) 4-connected to the cell of
 * the road node nearest the hot-zone centre. Null when the map has no off-road raster.
 */
function reachableCells(map: GameMap): Uint8Array | null {
  const ci = map.collision;
  if (!ci.raster || map.graph.ids.length === 0) return null;
  const { rw, rh, rx0, ry0 } = ci;
  const walk = walkableMask(ci);
  const open = (i: number): boolean => walk[i] === 1;
  const s = nodePos(map.graph, nearestNode(map.graph, map.data.hotZone));
  const sx = Math.floor(s.x - rx0);
  const sy = Math.floor(s.y - ry0);
  // The seed node's own cell, or the nearest open cell within a few metres of it.
  let seed = -1;
  for (let rad = 0; rad <= 5 && seed < 0; rad++) {
    for (let y = sy - rad; y <= sy + rad && seed < 0; y++) {
      for (let x = sx - rad; x <= sx + rad; x++) {
        if (x < 0 || y < 0 || x >= rw || y >= rh) continue;
        if (open(y * rw + x)) { seed = y * rw + x; break; }
      }
    }
  }
  if (seed < 0) return null;
  const seen = new Uint8Array(rw * rh);
  const stack = new Int32Array(rw * rh);
  let top = 0;
  seen[seed] = 1;
  stack[top++] = seed;
  while (top > 0) {
    const i = stack[--top]!;
    const x = i % rw;
    const push = (j: number): void => {
      if (seen[j] === 0 && open(j)) { seen[j] = 1; stack[top++] = j; }
    };
    if (x > 0) push(i - 1);
    if (x < rw - 1) push(i + 1);
    if (i >= rw) push(i - rw);
    if (i < rw * (rh - 1)) push(i + rw);
  }
  return seen;
}

/** True when some reachable cell centre lies within `r` of `p`. */
function reachableNear(ci: CollisionIndex, seen: Uint8Array, p: Vec, r: number): boolean {
  const x0 = Math.max(0, Math.floor(p.x - r - ci.rx0));
  const x1 = Math.min(ci.rw - 1, Math.floor(p.x + r - ci.rx0));
  const y0 = Math.max(0, Math.floor(p.y - r - ci.ry0));
  const y1 = Math.min(ci.rh - 1, Math.floor(p.y + r - ci.ry0));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (seen[y * ci.rw + x] !== 1) continue;
      if (Math.hypot(ci.rx0 + x + 0.5 - p.x, ci.ry0 + y + 0.5 - p.y) <= r) return true;
    }
  }
  return false;
}

const placesCache = new WeakMap<GameMap, Place[]>();

/**
 * Delivery points: POIs whose snapped node exists in the road graph, placed at that node. With the
 * off-road raster on, a POI is kept only if a cell within DELIVERY_RADIUS of its node is walkable
 * (road/green, inside the boundary, not in a building) and connected to the hot zone (so every pickup/dropoff can actually be reached). Cached per map;
 * the filter is skipped if it would leave fewer than two points.
 */
export function deliveryPlaces(map: GameMap): Place[] {
  const hit = placesCache.get(map);
  if (hit) return hit;
  const g = map.graph;
  const all: Place[] = [];
  for (const poi of map.data.pois) {
    if (!g.idToIndex.has(poi.node)) continue;
    const p = nodePos(g, poi.node);
    all.push({ x: p.x, y: p.y, name: poi.name });
  }
  const seen = reachableCells(map);
  let out = all;
  if (seen) {
    const ok = all.filter((p) => reachableNear(map.collision, seen, p, DELIVERY_RADIUS));
    if (ok.length >= 2) out = ok;
  }
  placesCache.set(map, out);
  return out;
}

function places(w: World): Place[] {
  return deliveryPlaces(w.map);
}

const dist = (a: Place, b: Place): number => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * A new offer between two distinct reachable points, both within MISSION_RADIUS of `at` (default: the hot-zone
 * centre), DELIVERY_MIN_DIST..MAX_DIST apart.
 */
export function makeOffer(w: World, at?: Vec): Offer {
  const every = places(w);
  if (every.length < 2) throw new Error('makeOffer: need at least two reachable POIs');
  const inArea = every.filter((p) => (at ? Math.hypot(p.x - at.x, p.y - at.y) <= MISSION_RADIUS : inMissionArea(w, p)));
  // Tiny maps with fewer than two places in the area use every place (and the relax logic below).
  const all = inArea.length >= 2 ? inArea : every;
  const draw = (): Place => w.rng.pick(all);
  // A pickup with no partner at all >= the minimum away is redrawn.
  let pickup = draw();
  for (let k = 0; k < 20 && !all.some((p) => dist(pickup, p) >= DELIVERY_MIN_DIST); k++) pickup = draw();
  const inRange = (p: Place): boolean => {
    const d = dist(pickup, p);
    return d >= DELIVERY_MIN_DIST && d <= DELIVERY_MAX_DIST;
  };
  let candidates = all.filter(inRange);
  if (candidates.length === 0) {
    // Max cannot be met (tiny map): relax it, keeping the minimum if any point satisfies it.
    const far = all.filter((p) => dist(pickup, p) >= DELIVERY_MIN_DIST);
    candidates = far.length > 0 ? far : all.filter((p) => dist(pickup, p) > 0);
  }
  const dropoff = w.rng.pick(candidates);
  const d = dist(pickup, dropoff);
  const timeLimit = Math.round(TIMER_BASE + (TIMER_SLACK * d) / TIMER_ASSUMED_SPEED);
  return {
    id: newId(w, 'o'),
    pickup,
    dropoff,
    payout: Math.round(PAYOUT_BASE + PAYOUT_PER_M * d),
    timeLimit,
    expiresAt: w.time + OFFER_EXPIRY_FACTOR * timeLimit,
  };
}

/** A carried package falls to the ground where the player is (Task 10 death, `removePlayer`). */
export function dropPackage(w: World, playerId: string): GameEvent[] {
  const p = w.players.get(playerId);
  if (!p || !p.carrying) return [];
  const at = findFreeSpot(w.map, { x: p.x, y: p.y }, WALKER_RADIUS);
  const drop: Drop = { id: newId(w, 'd'), x: at.x, y: at.y, pkg: p.carrying };
  w.drops.set(drop.id, drop);
  p.carrying = null;
  return [{ type: 'dropped', dropId: drop.id, fromId: playerId }];
}

function near(p: Player, x: number, y: number, r: number): boolean {
  return Math.hypot(p.x - x, p.y - y) <= r;
}

/** Offers, pickups, deliveries, expiry and package stealing. Only runs while `playing`. */
export function stepDeliveries(w: World, _dt: number): GameEvent[] {
  const events: GameEvent[] = [];
  if (w.phase !== 'playing') return events;

  for (const [id, d] of w.drops) {
    if (w.time > d.pkg.deadline) {
      w.drops.delete(id);
      events.push({ type: 'expired', playerId: null });
    }
  }

  // Players are processed in insertion order, so contention for one drop goes to the first.
  for (const p of w.players.values()) {
    if (!p.alive || p.defender) continue; // block defenders only guard

    // An offer nobody picked up (e.g. a pickup the player can't find) is replaced on the next tick.
    let offerExpired = false;
    if (p.offer && !p.carrying && w.time > p.offer.expiresAt) {
      p.offer = null;
      offerExpired = true;
      events.push({ type: 'expired', playerId: p.id });
    }

    if (p.carrying && w.time > p.carrying.deadline) {
      p.carrying = null;
      events.push({ type: 'expired', playerId: p.id });
    }

    if (p.carrying) {
      const c = p.carrying;
      if (near(p, c.dropoff.x, c.dropoff.y, DELIVERY_RADIUS)) {
        p.cash += c.payout;
        p.carrying = null;
        events.push({ type: 'delivered', playerId: p.id, payout: c.payout });
      }
    } else {
      const reach = p.carId !== null ? DELIVERY_RADIUS : DROP_PICKUP_RADIUS;
      let taken: Drop | null = null;
      let best = Infinity;
      for (const d of w.drops.values()) {
        const dd = Math.hypot(p.x - d.x, p.y - d.y);
        if (dd <= reach && dd < best) {
          best = dd;
          taken = d;
        }
      }
      if (taken) {
        w.drops.delete(taken.id);
        p.carrying = taken.pkg; // keeps its original deadline and dropoff; p.offer is untouched
        events.push({ type: 'pickedUp', playerId: p.id, stolen: true, dropId: taken.id });
      } else if (p.offer && near(p, p.offer.pickup.x, p.offer.pickup.y, DELIVERY_RADIUS)) {
        const o = p.offer;
        p.carrying = { offerId: o.id, dropoff: o.dropoff, payout: o.payout, deadline: w.time + o.timeLimit };
        p.offer = null;
        events.push({ type: 'pickedUp', playerId: p.id, stolen: false });
      }
    }

    if (!p.offer && !p.carrying && !offerExpired) p.offer = makeOffer(w, p);
  }
  return events;
}
