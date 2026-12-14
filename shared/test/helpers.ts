import type { MapData, PlayerInput, World } from '../src/types';
import { loadGameMap, type GameMap } from '../src/gameMap';
import { createWorld } from '../src/sim/world';

/** Non-identity node ids so id/index mix-ups fail tests. */
export const nid = (k: number): number => 1000 + 7 * k;

export function makeTestData(): MapData {
  const nodes: MapData['roads']['nodes'] = [];
  const pois: MapData['pois'] = [];
  for (let j = 0; j < 5; j++)
    for (let i = 0; i < 5; i++) {
      const k = j * 5 + i;
      const id = nid(k);
      nodes.push({ id, x: i * 100, y: j * 100 });
      pois.push({ id: `p${k}`, name: `N${k}`, x: i * 100, y: j * 100, node: id });
    }
  const edges: MapData['roads']['edges'] = [];
  let eid = 1;
  for (let j = 0; j < 5; j++)
    for (let i = 0; i < 5; i++) {
      const k = j * 5 + i;
      if (i < 4) edges.push({ id: eid++, a: nid(k), b: nid(k + 1), oneway: k === 0, cls: 'residential' });
      if (j < 4) edges.push({ id: eid++, a: nid(k), b: nid(k + 5), oneway: false, cls: 'residential' });
    }
  return {
    version: 2,
    origin: { lat: 0, lon: 0 },
    bounds: { minX: -50, minY: -50, maxX: 450, maxY: 450 },
    boundary: [{ x: -50, y: -50 }, { x: 450, y: -50 }, { x: 450, y: 450 }, { x: -50, y: 450 }],
    roads: { nodes, edges },
    buildings: [{ pts: [{ x: 130, y: 130 }, { x: 170, y: 130 }, { x: 170, y: 170 }, { x: 130, y: 170 }], levels: 1, kind: 'real' }],
    areas: [],
    lines: [],
    labels: [],
    pois,
    hotZone: { x: 200, y: 200, r: 150 },
  };
}

export function makeTestMap(): GameMap {
  return loadGameMap(makeTestData(), { offroadSolid: false });
}

/** `createWorld(makeTestMap(), 1)` with the parked cars cleared. */
export function makeTestWorld(): World {
  const w = createWorld(makeTestMap(), 1);
  w.cars.clear();
  return w;
}

/** An idle input with the given counters. */
export function idle(over: Partial<PlayerInput> = {}): PlayerInput {
  return { up: false, down: false, left: false, right: false, fire: false, aim: 0, use: 0, start: 0, take: 0, ...over };
}
