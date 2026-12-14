import type { Vec, World } from '../types';
import type { GameMap } from '../gameMap';
import { isSolid } from '../collision';
import { nearestNode, nodePos, randomNode } from '../roadGraph';
import { SPAWN_MIN_DIST_FROM_PLAYERS, WALKER_RADIUS } from '../constants';

import { inMissionArea } from './missionArea';
import { anchorsOf, blockById, zoneAt } from '../turf/blockIndex';

const SEARCH_MAX = 30;
const SEARCH_STEP = 1;

/** True when a circle of radius `r` at `p` is clear: centre plus 8 rim points not solid. */
export function isFreeCircle(map: GameMap, p: Vec, r: number): boolean {
  const ci = map.collision;
  if (isSolid(ci, p)) return false;
  for (let k = 0; k < 8; k++) {
    const t = (k / 8) * 2 * Math.PI;
    if (isSolid(ci, { x: p.x + Math.cos(t) * r, y: p.y + Math.sin(t) * r })) return false;
  }
  return true;
}

/**
 * Nearest clear spot for a circle of radius `r`: spiral outward from `near` in 1 m rings
 * (≈1 m arc steps) up to 30 m. Falls back to the nearest road node.
 */
export function findFreeSpot(map: GameMap, near: Vec, r: number): Vec {
  if (isFreeCircle(map, near, r)) return { x: near.x, y: near.y };
  for (let d = SEARCH_STEP; d <= SEARCH_MAX; d += SEARCH_STEP) {
    const n = Math.max(8, Math.ceil((2 * Math.PI * d) / SEARCH_STEP));
    for (let k = 0; k < n; k++) {
      const t = (k / n) * 2 * Math.PI;
      const p = { x: near.x + Math.cos(t) * d, y: near.y + Math.sin(t) * d };
      if (isFreeCircle(map, p, r)) return p;
    }
  }
  return nodePos(map.graph, nearestNode(map.graph, near));
}

/**
 * A random anchor (standable curb point, see Block.anchors) of a random block of the player's crew that is not under
 * attack; null when none applies (the caller falls back to the old rule).
 */
function crewSpawn(w: World, playerId: string): Vec | null {
  const t = w.turf;
  const crew = t?.crewOf.get(playerId);
  if (!t || !crew) return null;
  const mine: number[] = [];
  for (const [id, o] of t.owner) if (o === crew && !t.underAttack.has(id)) mine.push(id);
  if (mine.length === 0) return null;
  mine.sort((a, b) => a - b); // Map order is insertion order; sort so determinism does not depend on it
  const b = blockById(t.blocks, w.rng.pick(mine));
  const a = w.rng.pick(anchorsOf(b));
  if (isFreeCircle(w.map, a, WALKER_RADIUS)) return { x: a.x, y: a.y };
  // Only hand-made blocks without anchors get here (the interior point stands in): the nearest clear spot, if it is
  // still in the block's zone (else it would be someone else's turf).
  const spot = findFreeSpot(w.map, a, WALKER_RADIUS);
  return zoneAt(t.blocks, spot) === b.id ? spot : { x: a.x, y: a.y };
}

/**
 * A random road node inside the mission area and at least SPAWN_MIN_DIST_FROM_PLAYERS
 * from every alive player; failing that, any such node on the map; if none qualifies, the farthest of 20 random nodes. Snapped to a free spot.
 */
export function chooseSpawn(w: World, playerId?: string): Vec {
  const g = w.map.graph;
  const own = playerId === undefined ? null : crewSpawn(w, playerId);
  if (own) return own;
  const alive = [...w.players.values()].filter((p) => p.alive);
  const minDist = (p: Vec): number => {
    let m = Infinity;
    for (const o of alive) m = Math.min(m, Math.hypot(p.x - o.x, p.y - o.y));
    return m;
  };
  const far = (id: number): boolean => minDist(nodePos(g, id)) >= SPAWN_MIN_DIST_FROM_PLAYERS;
  const inArea = (id: number): boolean => inMissionArea(w, nodePos(g, id));
  let pos: Vec;
  try {
    // Prefer the mission area so a new life is close to the action.
    try {
      pos = nodePos(g, randomNode(g, w.rng, (id) => inArea(id) && far(id)));
    } catch {
      pos = nodePos(g, randomNode(g, w.rng, far));
    }
  } catch {
    let best = nodePos(g, randomNode(g, w.rng));
    let bd = minDist(best);
    for (let i = 1; i < 20; i++) {
      const c = nodePos(g, randomNode(g, w.rng));
      const d = minDist(c);
      if (d > bd) {
        best = c;
        bd = d;
      }
    }
    pos = best;
  }
  return findFreeSpot(w.map, pos, WALKER_RADIUS);
}
