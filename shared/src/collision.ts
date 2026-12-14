import type { MapData, Vec } from './types';
import { ROAD_WIDTH, SIDEWALK_MARGIN } from './constants';

export interface CollisionIndex {
  data: MapData;
  cellSize: number;
  gx0: number;
  gy0: number;
  gw: number;
  gh: number;
  /** grid cell -> building indices whose bbox overlaps it */
  cells: number[][];
  /** per building: bbox [minX,minY,maxX,maxY] */
  bboxes: number[][];
  /** off-road raster (1 m cells); 1 = solid. null when disabled. */
  raster: Uint8Array | null;
  rw: number;
  rh: number;
  rx0: number;
  ry0: number;
}

export type ResolveResult = { x: number; y: number; hit: boolean; normal: Vec | null };

export function pointInPoly(poly: Vec[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function closestOnSeg(a: Vec, b: Vec, px: number, py: number): { x: number; y: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 === 0 ? 0 : ((px - a.x) * dx + (py - a.y) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

export function buildCollision(
  data: MapData,
  opts: { cellSize?: number; offroadSolid?: boolean } = {},
): CollisionIndex {
  const cellSize = opts.cellSize ?? 50;
  const offroadSolid = opts.offroadSolid ?? true;
  const b = data.bounds;
  const gx0 = b.minX;
  const gy0 = b.minY;
  const gw = Math.max(1, Math.ceil((b.maxX - b.minX) / cellSize) + 1);
  const gh = Math.max(1, Math.ceil((b.maxY - b.minY) / cellSize) + 1);
  const cells: number[][] = Array.from({ length: gw * gh }, () => []);
  const bboxes: number[][] = [];
  data.buildings.forEach(({ pts: poly }, bi) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of poly) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    bboxes.push([minX, minY, maxX, maxY]);
    const cx0 = Math.max(0, Math.floor((minX - gx0) / cellSize));
    const cx1 = Math.min(gw - 1, Math.floor((maxX - gx0) / cellSize));
    const cy0 = Math.max(0, Math.floor((minY - gy0) / cellSize));
    const cy1 = Math.min(gh - 1, Math.floor((maxY - gy0) / cellSize));
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) cells[cy * gw + cx]!.push(bi);
  });
  const ci: CollisionIndex = {
    data, cellSize, gx0, gy0, gw, gh, cells, bboxes,
    raster: null, rw: 0, rh: 0, rx0: b.minX, ry0: b.minY,
  };
  if (offroadSolid) buildRaster(ci);
  return ci;
}

function buildRaster(ci: CollisionIndex): void {
  const { data } = ci;
  const b = data.bounds;
  const rw = Math.ceil(b.maxX - b.minX) + 1;
  const rh = Math.ceil(b.maxY - b.minY) + 1;
  const r = new Uint8Array(rw * rh).fill(1);
  const nodes = new Map<number, Vec>();
  for (const n of data.roads.nodes) nodes.set(n.id, n);
  // thick segment stamping
  for (const e of data.roads.edges) {
    const a = nodes.get(e.a);
    const c = nodes.get(e.b);
    if (!a || !c) continue;
    const hw = ROAD_WIDTH[e.cls] / 2 + SIDEWALK_MARGIN;
    const x0 = Math.max(0, Math.floor(Math.min(a.x, c.x) - hw - b.minX));
    const x1 = Math.min(rw - 1, Math.ceil(Math.max(a.x, c.x) + hw - b.minX));
    const y0 = Math.max(0, Math.floor(Math.min(a.y, c.y) - hw - b.minY));
    const y1 = Math.min(rh - 1, Math.ceil(Math.max(a.y, c.y) + hw - b.minY));
    const hw2 = hw * hw;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = b.minX + x + 0.5;
        const py = b.minY + y + 0.5;
        const q = closestOnSeg(a, c, px, py);
        const dx = px - q.x;
        const dy = py - q.y;
        if (dx * dx + dy * dy <= hw2) r[y * rw + x] = 0;
      }
    }
  }
  // green areas: scanline even-odd fill at cell centers
  for (const area of data.areas) {
    if (area.kind !== 'green') continue;
    const poly = area.poly;
    if (poly.length < 3) continue;
    let minY = Infinity, maxY = -Infinity;
    for (const p of poly) { if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }
    const y0 = Math.max(0, Math.floor(minY - b.minY));
    const y1 = Math.min(rh - 1, Math.ceil(maxY - b.minY));
    for (let y = y0; y <= y1; y++) {
      const py = b.minY + y + 0.5;
      const xsIn: number[] = [];
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const p = poly[i]!;
        const q = poly[j]!;
        if (p.y > py !== q.y > py) xsIn.push(((q.x - p.x) * (py - p.y)) / (q.y - p.y) + p.x);
      }
      xsIn.sort((m, n) => m - n);
      for (let k = 0; k + 1 < xsIn.length; k += 2) {
        const xa = Math.max(0, Math.ceil(xsIn[k]! - b.minX - 0.5));
        const xb = Math.min(rw - 1, Math.floor(xsIn[k + 1]! - b.minX - 0.5));
        for (let x = xa; x <= xb; x++) r[y * rw + x] = 0;
      }
    }
  }
  ci.raster = r;
  ci.rw = rw;
  ci.rh = rh;
}

function rasterSolid(ci: CollisionIndex, x: number, y: number): boolean {
  if (!ci.raster) return false;
  const cx = Math.floor(x - ci.rx0);
  const cy = Math.floor(y - ci.ry0);
  if (cx < 0 || cy < 0 || cx >= ci.rw || cy >= ci.rh) return true;
  return ci.raster[cy * ci.rw + cx] === 1;
}

function candidates(ci: CollisionIndex, minX: number, minY: number, maxX: number, maxY: number): number[] {
  const cs = ci.cellSize;
  const cx0 = Math.max(0, Math.floor((minX - ci.gx0) / cs));
  const cx1 = Math.min(ci.gw - 1, Math.floor((maxX - ci.gx0) / cs));
  const cy0 = Math.max(0, Math.floor((minY - ci.gy0) / cs));
  const cy1 = Math.min(ci.gh - 1, Math.floor((maxY - ci.gy0) / cs));
  const out = new Set<number>();
  for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) for (const bi of ci.cells[cy * ci.gw + cx]!) out.add(bi);
  return [...out];
}

export function isInsideBuilding(ci: CollisionIndex, p: Vec): boolean {
  for (const bi of candidates(ci, p.x, p.y, p.x, p.y)) {
    const bb = ci.bboxes[bi]!;
    if (p.x < bb[0]! || p.x > bb[2]! || p.y < bb[1]! || p.y > bb[3]!) continue;
    if (pointInPoly(ci.data.buildings[bi]!.pts, p.x, p.y)) return true;
  }
  return false;
}

export function isInsideBoundary(ci: CollisionIndex, p: Vec): boolean {
  return pointInPoly(ci.data.boundary, p.x, p.y);
}

/** Building, off-road solid cell, or outside the boundary. */
export function isSolid(ci: CollisionIndex, p: Vec): boolean {
  return isInsideBuilding(ci, p) || rasterSolid(ci, p.x, p.y) || !isInsideBoundary(ci, p);
}

function pushOutOfBuildings(ci: CollisionIndex, pos: Vec, r: number): Vec | null {
  let hitN: Vec | null = null;
  for (let it = 0; it < 3; it++) {
    let moved = false;
    for (const bi of candidates(ci, pos.x - r, pos.y - r, pos.x + r, pos.y + r)) {
      const poly = ci.data.buildings[bi]!.pts;
      let bestD = Infinity;
      let bq = { x: 0, y: 0 };
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const q = closestOnSeg(poly[j]!, poly[i]!, pos.x, pos.y);
        const d = Math.hypot(pos.x - q.x, pos.y - q.y);
        if (d < bestD) { bestD = d; bq = q; }
      }
      const inside = pointInPoly(poly, pos.x, pos.y);
      if (!inside && bestD >= r) continue;
      let nx: number, ny: number;
      if (inside) {
        nx = bq.x - pos.x; ny = bq.y - pos.y;
      } else {
        nx = pos.x - bq.x; ny = pos.y - bq.y;
      }
      const l = Math.hypot(nx, ny);
      if (l < 1e-9) { nx = 1; ny = 0; } else { nx /= l; ny /= l; }
      // outward normal n; place center at edge point + n*r
      pos.x = bq.x + nx * r;
      pos.y = bq.y + ny * r;
      hitN = { x: nx, y: ny };
      moved = true;
    }
    if (!moved) break;
  }
  return hitN;
}

const SAMPLE_DIRS: Vec[] = Array.from({ length: 8 }, (_, i) => ({
  x: Math.cos((i * Math.PI) / 4),
  y: Math.sin((i * Math.PI) / 4),
}));

function pushOutOfRaster(ci: CollisionIndex, pos: Vec, r: number): Vec | null {
  if (!ci.raster) return null;
  let hitN: Vec | null = null;
  for (let it = 0; it < 12; it++) {
    let sx = 0, sy = 0, n = 0;
    const centerSolid = rasterSolid(ci, pos.x, pos.y);
    for (const d of SAMPLE_DIRS) {
      if (rasterSolid(ci, pos.x + d.x * r, pos.y + d.y * r)) { sx -= d.x; sy -= d.y; n++; }
    }
    if (n === 0 && !centerSolid) break;
    let l = Math.hypot(sx, sy);
    if (centerSolid && l < 1e-6) {
      // enclosed: jump to nearest walkable cell center by ring search
      let found = false;
      for (let rad = 1; rad <= 40 && !found; rad++) {
        for (let k = 0; k < 16 && !found; k++) {
          const a = (k * Math.PI) / 8;
          const tx = pos.x + Math.cos(a) * rad;
          const ty = pos.y + Math.sin(a) * rad;
          if (!rasterSolid(ci, tx, ty)) {
            sx = Math.cos(a); sy = Math.sin(a); l = 1;
            pos.x = tx; pos.y = ty; found = true;
          }
        }
      }
      if (found) { hitN = { x: sx, y: sy }; continue; }
      break;
    }
    if (l < 1e-6) break;
    sx /= l; sy /= l;
    const step = centerSolid ? Math.max(0.5, r) : Math.min(0.5, r);
    pos.x += sx * step;
    pos.y += sy * step;
    hitN = { x: sx, y: sy };
  }
  return hitN;
}

export function resolveCircle(ci: CollisionIndex, p: Vec, r: number): ResolveResult {
  const pos = { x: p.x, y: p.y };
  let normal: Vec | null = null;
  for (let it = 0; it < 3; it++) {
    const nb = pushOutOfBuildings(ci, pos, r);
    const nr = pushOutOfRaster(ci, pos, r);
    if (nb) normal = nb;
    if (nr) normal = nr;
    if (!nb && !nr) break;
  }
  return { x: pos.x, y: pos.y, hit: normal !== null, normal };
}

/** First hit point of segment a->b against building edges, or null. */
export function segmentHitsBuilding(ci: CollisionIndex, a: Vec, b: Vec): Vec | null {
  if (isInsideBuilding(ci, a)) return { x: a.x, y: a.y };
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  let bestT = Infinity;
  for (const bi of candidates(ci, Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y))) {
    const poly = ci.data.buildings[bi]!.pts;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const p = poly[j]!;
      const q = poly[i]!;
      const sx = q.x - p.x;
      const sy = q.y - p.y;
      const den = rx * sy - ry * sx;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((p.x - a.x) * sy - (p.y - a.y) * sx) / den;
      const u = ((p.x - a.x) * ry - (p.y - a.y) * rx) / den;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && t < bestT) bestT = t;
    }
  }
  return bestT === Infinity ? null : { x: a.x + rx * bestT, y: a.y + ry * bestT };
}
