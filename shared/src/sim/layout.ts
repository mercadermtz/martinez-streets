import type { Car, Vec, World } from '../types';
import { nodePos, outEdges, randomNode } from '../roadGraph';
import { AI_CENTRE_SHARE, CAR_HEALTH, CAR_RADIUS, PARKED_CAR_COUNT } from '../constants';
import { inMissionArea } from './missionArea';
import { findFreeSpot } from './spawn';
import { spawnInitialTraffic } from './traffic';

/** Parked cars sit this far right of the road centre line (curb side). */
const PARK_OFFSET = 4;

export function newId(w: World, prefix: string): string {
  return `${prefix}${w.nextId++}`;
}

function spawnParkedCars(w: World): void {
  const g = w.map.graph;
  const hasOut = (id: number): boolean => outEdges(g, id).length > 0;
  const inArea = (id: number): boolean => hasOut(id) && inMissionArea(w, nodePos(g, id));
  const anyInArea = g.ids.some(inArea);
  for (let i = 0, tries = 0; i < PARKED_CAR_COUNT && tries < PARKED_CAR_COUNT * 10; tries++) {
    // AI_CENTRE_SHARE of the cars go where the deliveries are, so a walker can find wheels.
    const centre = anyInArea && w.rng.next() < AI_CENTRE_SHARE;
    const node = randomNode(g, w.rng, centre ? inArea : hasOut);
    const a = nodePos(g, node);
    const b = nodePos(g, w.rng.pick(outEdges(g, node)).to);
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    // Right of travel = angle + pi/2 = (-sin, cos).
    const want: Vec = { x: a.x - Math.sin(angle) * PARK_OFFSET, y: a.y + Math.cos(angle) * PARK_OFFSET };
    const pos = findFreeSpot(w.map, want, CAR_RADIUS);
    let clash = false;
    for (const c of w.cars.values()) if (Math.hypot(c.x - pos.x, c.y - pos.y) < 2 * CAR_RADIUS + 0.5) clash = true;
    if (clash) continue;
    const id = newId(w, 'c');
    const car: Car = { id, x: pos.x, y: pos.y, angle, speed: 0, health: CAR_HEALTH, driverId: null, ai: null, burning: false, burnT: 0 };
    w.cars.set(id, car);
    i++;
  }
}

/** Initial car layout, shared by createWorld and resetRound. Includes AI traffic. */
export function layoutCars(w: World): void {
  spawnParkedCars(w);
  spawnInitialTraffic(w);
}
