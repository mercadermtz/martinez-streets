import type { MapData } from './types';
import { buildCollision, type CollisionIndex } from './collision';
import { buildRoadGraph, type RoadGraph } from './roadGraph';

export type GameMap = { data: MapData; collision: CollisionIndex; graph: RoadGraph };

export function loadGameMap(data: MapData, opts?: { cellSize?: number; offroadSolid?: boolean }): GameMap {
  if ((data as { version: number }).version !== 2) {
    throw new Error(`unsupported map version ${(data as { version: number }).version}: regenerate with tools/osm (map v2 expected)`);
  }
  return { data, collision: buildCollision(data, opts), graph: buildRoadGraph(data) };
}
