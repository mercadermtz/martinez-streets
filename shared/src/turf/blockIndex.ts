import type { Vec } from '../types';
import { ZONE_REACH_M } from '../constants';

export interface Block {
  id: number;
  poly: Vec[];
  centroid: Vec;
  /** Outer-ring area minus holes. */
  area: number;
  /** Inner rings (>= 600 m2) that are not part of the block, e.g. a street enclosed by it. */
  holes: Vec[][];
  /** A point inside the polygon and outside every hole (centroids of concave blocks can fall outside). */
  interiorPoint: Vec;
  /**
   * Up to 6 standable points (a clear circle of WALKER_RADIUS + 0.2) in the block's zone, spread around its curb;
   * generated offline (tools/osm/blocks.ts). Defenders and crew spawns use them. Hand-made test blocks may leave it empty.
   */
  anchors: Vec[];
  name: string;
  neighbours: number[];
}

export interface BlockIndex {
  blocks: Block[];
  byId: Map<number, Block>;
  cell: number;
  cells: Map<number, number[]>;
  /** ZONE_CELL grid cell -> blocks some point of the cell is inside or within ZONE_REACH_M of (zoneAt candidates), ascending id. */
  zoneCells: Map<number, ZoneEntry[]>;
}

/** A zoneAt candidate: the block and its (ungrown) bbox. */
export interface ZoneEntry {
  block: Block;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const CELL = 50;
/** zoneAt's grid: smaller than CELL so a cell lists fewer candidates. */
const ZONE_CELL = 30;
const key = (cx: number, cy: number): number => (cx + 32768) * 65536 + (cy + 32768);

export function inPoly(p: Vec, poly: Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (!a || !b) continue;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Inside the outer ring and outside every hole. Points exactly on an edge or vertex are unspecified (either answer). */
export function pointInBlock(b: Pick<Block, 'poly' | 'holes'>, p: Vec): boolean {
  if (!inPoly(p, b.poly)) return false;
  for (const h of b.holes) if (inPoly(p, h)) return false;
  return true;
}

function addToCells<T>(cells: Map<number, T[]>, cell: number, id: T, minX: number, minY: number, maxX: number, maxY: number): void {
  for (let cx = Math.floor(minX / cell); cx <= Math.floor(maxX / cell); cx++) {
    for (let cy = Math.floor(minY / cell); cy <= Math.floor(maxY / cell); cy++) {
      const k = key(cx, cy);
      const list = cells.get(k);
      if (list) list.push(id);
      else cells.set(k, [id]);
    }
  }
}

export function loadBlocks(data: { blocks: Block[] }): BlockIndex {
  const byId = new Map<number, Block>();
  const cells = new Map<number, number[]>();
  const zoneCells = new Map<number, ZoneEntry[]>();
  // ascending id so every candidate list is sorted: zoneAt's tie rule then needs no sort
  for (const b of [...data.blocks].sort((p, q) => p.id - q.id)) {
    byId.set(b.id, b);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of b.poly) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    addToCells(cells, CELL, b.id, minX, minY, maxX, maxY);
    const r = ZONE_REACH_M;
    addToCells(zoneCells, ZONE_CELL, { block: b, minX, minY, maxX, maxY }, minX - r, minY - r, maxX + r, maxY + r);
  }
  // Keep only the candidates a point of the cell can reach: the centre is inside the block, or its ring is within
  // ZONE_REACH_M + half the cell diagonal of the centre (a bbox overlap alone lists many blocks no point can reach).
  const half = (ZONE_CELL * Math.SQRT2) / 2;
  const lim = (ZONE_REACH_M + half) ** 2;
  for (const [k, list] of zoneCells) {
    const c = { x: (Math.floor(k / 65536) - 32768 + 0.5) * ZONE_CELL, y: ((k % 65536) - 32768 + 0.5) * ZONE_CELL };
    const keep = list.filter((e) => {
      let d = ringDist2(c, e.block.poly, Infinity);
      for (const h of e.block.holes) d = ringDist2(c, h, d);
      return d <= lim || pointInBlock(e.block, c);
    });
    if (keep.length > 0) zoneCells.set(k, keep);
    else zoneCells.delete(k);
  }
  return { blocks: data.blocks, byId, cell: CELL, cells, zoneCells };
}

/** Id of the block containing p, or null (streets, holes, outside the boundary). Edge/vertex hits are unspecified. */
export function blockAt(idx: BlockIndex, p: Vec): number | null {
  const ids = idx.cells.get(key(Math.floor(p.x / idx.cell), Math.floor(p.y / idx.cell)));
  if (!ids) return null;
  for (const id of ids) {
    const b = idx.byId.get(id);
    if (b && pointInBlock(b, p)) return id;
  }
  return null;
}

function segDist2(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  const ex = p.x - (a.x + t * dx);
  const ey = p.y - (a.y + t * dy);
  return ex * ex + ey * ey;
}

function ringDist2(p: Vec, ring: Vec[], best: number): number {
  let d = best;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j];
    const b = ring[i];
    if (a && b) d = Math.min(d, segDist2(p, a, b));
  }
  return d;
}

/**
 * The block whose zone holds p: the block containing p (blockAt), else the block whose outer or hole ring is nearest
 * to p when within ZONE_REACH_M (exact distance; an exact tie goes to the lower id), else null. Presence checks
 * (takeover, shop, HUD, hostility, defenders) use this; map painting and hover keep the strict blockAt.
 */
export function zoneAt(idx: BlockIndex, p: Vec): number | null {
  // One pass over the grown-bbox candidates: a containing block returns at once (blocks do not overlap, so this is
  // blockAt's answer); otherwise the nearest ring within reach.
  const list = idx.zoneCells.get(key(Math.floor(p.x / ZONE_CELL), Math.floor(p.y / ZONE_CELL)));
  if (!list) return null;
  const r = ZONE_REACH_M;
  let best = r * r;
  let bestId: number | null = null;
  for (const e of list) {
    const ox = Math.max(e.minX - p.x, 0, p.x - e.maxX);
    const oy = Math.max(e.minY - p.y, 0, p.y - e.maxY);
    const bd = ox * ox + oy * oy;
    if (bd === 0 && pointInBlock(e.block, p)) return e.block.id;
    if (bd > best) continue; // bbox already farther than the best so far (ties keep the lower id)
    let d = ringDist2(p, e.block.poly, Infinity);
    for (const h of e.block.holes) d = ringDist2(p, h, d);
    if (d < best || (d === best && bestId === null)) {
      best = d;
      bestId = e.block.id;
    }
  }
  return bestId;
}

/** The block's standable anchors; a block without any (hand-made test data) falls back to its interior point. */
export function anchorsOf(b: Block): Vec[] {
  return b.anchors.length > 0 ? b.anchors : [b.interiorPoint];
}

export function blockById(idx: BlockIndex, id: number): Block {
  const b = idx.byId.get(id);
  if (!b) throw new Error(`unknown block ${id}`);
  return b;
}

export function neighboursOf(idx: BlockIndex, id: number): number[] {
  return blockById(idx, id).neighbours;
}
