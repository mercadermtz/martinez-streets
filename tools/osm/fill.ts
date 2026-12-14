import polygonClipping from 'polygon-clipping';
import type { Geom, MultiPolygon, Pair } from 'polygon-clipping';
import { ROAD_WIDTH, WALKER_RADIUS, inPoly, makeRng, pointInBlock } from '@mg/shared';
import type { Block, BuildingKind, MapBuilding, MapData, Rng, Vec } from '@mg/shared';
import type { LanduseData, ZoneKind } from './landuse';

/**
 * Plausible houses, rows and sheds inside the turf blocks (spec 2026-10-29 Part 1 steps 2-10, with the 2026-11-04
 * revision: blocks are blocks.json's, anchors are reserved). Our own implementation of osm2city's "would-be buildings"
 * idea (GPL; no code taken). Pure and deterministic: per-block RNG from the rounded block centroid, blocks filled
 * independently, so a changed block only reshuffles its own houses.
 */

const SIDEWALK_M = 3;
/** Every generated vertex keeps this much extra clearance from road corridors and block rings (0.1 m output rounding). */
const INSET_M = 0.3;
const RAIL_BUFFER_M = 6;
const MOTORWAY_HALF_M = 6;
const JUNCTION_EXTRA_M = 6;
const REAL_MARGIN_M = 1.5;
const OPEN_MARGIN_M = 0.5;
const ANCHOR_CLEAR_M = WALKER_RADIUS + 1.2;
const MIN_FILL_AREA_M2 = 600;
const MIN_BUILDING_M2 = 40;
const PROBE_STEP_M = 2;
/** Side gap between non-attached neighbours = this x sqrt(width) (spec: ~sqrt(width); 0.75 was tried: +5 % buildings overall, no gain in the station square). */
const SIDE_GAP_FACTOR = 1;
/** A ring edge "faces a road" when its midpoint is within the corridor half-width plus this of a drivable road. */
const FACING_SLACK_M = 1.5;
const DENSE_STATION_M = 900;
const COVERAGE = { periphery: 0.45, dense: 0.55 } as const;
/**
 * The clearance polygon is inset this much at its sides (no-gap types) and front, so a neighbour sharing a party wall
 * exactly (terrace/attached rows), even after 0.1 m output rounding, does not count as overlap; real overlap does.
 */
const CLEAR_INSET_M = 0.15;
/** Intersection area below this is float noise along a shared wall. */
export const OVERLAP_EPS_M2 = 1e-6;
/** A candidate that keeps failing is redrawn after this many 2 m steps (a 40 m shed may never fit a small block). */
const REDRAW_AFTER = 4;

type GenType = 'detached' | 'terrace' | 'attached' | 'apartments' | 'shed';
const KIND: Record<GenType, BuildingKind> = { detached: 'house', terrace: 'terrace', attached: 'attached', apartments: 'apartments', shed: 'shed' };

/** Step 4: one type per block, drawn once. */
const TYPE_TABLE: Record<'periphery' | 'dense' | 'shops' | 'industrial', [GenType, number][]> = {
  periphery: [['detached', 75], ['terrace', 20], ['apartments', 5]],
  dense: [['detached', 25], ['attached', 45], ['apartments', 30]],
  shops: [['attached', 100]],
  industrial: [['shed', 100]],
};
/** Step 8: floors. */
const LEVELS: Record<GenType, [number, number][]> = {
  detached: [[1, 30], [2, 65], [3, 5]],
  terrace: [[1, 20], [2, 80]],
  attached: [[1, 40], [2, 45], [3, 15]],
  apartments: [[3, 30], [4, 40], [5, 25], [6, 5]],
  shed: [[1, 100]],
};
/** Step 5: [min, max] metres. w = frontage, d = depth, setback from the sidewalk edge (the block ring). */
const SIZE: Record<GenType, { w: [number, number]; d: [number, number]; setback: [number, number]; sideGap: boolean }> = {
  detached: { w: [8, 12], d: [10, 16], setback: [2, 4], sideGap: true },
  terrace: { w: [7, 9], d: [10, 12], setback: [0, 1], sideGap: false },
  attached: { w: [9, 20], d: [12, 18], setback: [0, 1], sideGap: false },
  apartments: { w: [15, 21], d: [10, 14], setback: [1, 3], sideGap: true },
  shed: { w: [15, 40], d: [15, 35], setback: [3, 8], sideGap: true },
};
const TERRACE_RUN: [number, number] = [3, 6];
const L_SHAPE_SHARE = 0.2;

const r1 = (v: number): number => {
  const x = Math.round(v * 10) / 10;
  return x === 0 ? 0 : x;
};
const uni = (rng: Rng, [a, b]: [number, number]): number => a + (b - a) * rng.next();
function weighted<T>(rng: Rng, table: [T, number][]): T {
  const total = table.reduce((s, [, w]) => s + w, 0);
  let x = rng.next() * total;
  for (const [v, w] of table) if ((x -= w) < 0) return v;
  return table[table.length - 1]![0];
}

// ---- geometry ----

export function segPointDist(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
function segsCross(a: Vec, b: Vec, c: Vec, d: Vec): boolean {
  const o = (p: Vec, q: Vec, r: Vec) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}
function segSegDist(a: Vec, b: Vec, c: Vec, d: Vec): number {
  if (segsCross(a, b, c, d)) return 0;
  return Math.min(segPointDist(a, c, d), segPointDist(b, c, d), segPointDist(c, a, b), segPointDist(d, a, b));
}
/** Distance from polygon `p` (filled) to segment a-b; 0 when they touch or the segment is inside. */
function polySegDist(p: Vec[], a: Vec, b: Vec): number {
  if (inPoly(a, p) || inPoly(b, p)) return 0;
  let d = Infinity;
  for (let i = 0; i < p.length; i++) d = Math.min(d, segSegDist(p[i]!, p[(i + 1) % p.length]!, a, b));
  return d;
}
/** Distance between two filled polygons; 0 when they overlap or one contains the other. */
function polyDist(p: Vec[], q: Vec[]): number {
  if (inPoly(p[0]!, q) || inPoly(q[0]!, p)) return 0;
  let d = Infinity;
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!, b = p[(i + 1) % p.length]!;
    for (let j = 0; j < q.length; j++) d = Math.min(d, segSegDist(a, b, q[j]!, q[(j + 1) % q.length]!));
    if (d === 0) return 0;
  }
  return d;
}
function polyPointDist(p: Vec[], c: Vec): number {
  if (inPoly(c, p)) return 0;
  let d = Infinity;
  for (let i = 0; i < p.length; i++) d = Math.min(d, segPointDist(c, p[i]!, p[(i + 1) % p.length]!));
  return d;
}
function area(pts: Vec[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!, q = pts[(i + 1) % pts.length]!;
    s += p.x * q.y - q.x * p.y;
  }
  return Math.abs(s) / 2;
}
/** Vertex mean (what the tests and the CLI use to assign a footprint to a square or block). */
export function centroid(pts: Vec[]): Vec {
  return { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length };
}
type Box = [number, number, number, number];
function boxOf(pts: Vec[], pad = 0): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}
const multiArea = (m: MultiPolygon): number =>
  m.reduce((s, poly) => s + poly.reduce((t, ring, i) => t + (i === 0 ? 1 : -1) * area(ring.map(([x, y]) => ({ x, y }))), 0), 0);
/** Intersection area of two footprints (0 when they only share an edge); a clipping failure counts as overlap. */
function overlapArea(p: Vec[], q: Vec[]): number {
  try {
    return multiArea(polygonClipping.intersection([ring(p)], [ring(q)]));
  } catch {
    return Infinity;
  }
}
const ring = (pts: Vec[]): Pair[] => [...pts.map((p): Pair => [p.x, p.y]), [pts[0]!.x, pts[0]!.y]];

/** Uniform 50 m bucket grid of items by bbox; query returns each item once, in insertion order. */
class Grid<T> {
  private cells = new Map<number, number[]>();
  private items: { it: T; box: Box }[] = [];
  private static C = 50;
  private static key = (cx: number, cy: number) => (cx + 32768) * 65536 + (cy + 32768);
  add(it: T, box: Box): void {
    const i = this.items.length;
    this.items.push({ it, box });
    const C = Grid.C;
    for (let cx = Math.floor(box[0] / C); cx <= Math.floor(box[2] / C); cx++)
      for (let cy = Math.floor(box[1] / C); cy <= Math.floor(box[3] / C); cy++) {
        const k = Grid.key(cx, cy);
        const l = this.cells.get(k);
        if (l) l.push(i);
        else this.cells.set(k, [i]);
      }
  }
  query(box: Box): T[] {
    const C = Grid.C;
    const seen = new Set<number>();
    for (let cx = Math.floor(box[0] / C); cx <= Math.floor(box[2] / C); cx++)
      for (let cy = Math.floor(box[1] / C); cy <= Math.floor(box[3] / C); cy++)
        for (const i of this.cells.get(Grid.key(cx, cy)) ?? []) {
          const b = this.items[i]!.box;
          if (b[0] <= box[2] && b[2] >= box[0] && b[1] <= box[3] && b[3] >= box[1]) seen.add(i);
        }
    return [...seen].sort((a, b) => a - b).map((i) => this.items[i]!.it);
  }
}

// ---- static obstacles shared by every block ----

type Seg = { a: Vec; b: Vec; r: number };
interface World {
  /** Drivable roads (all classes), rail and motorway, each with its clearance radius. */
  segs: Grid<Seg>;
  /** Non-service road segments with their corridor half-width (what block rings face), and whether primary/secondary. */
  fronts: Grid<{ a: Vec; b: Vec; hw: number; major: boolean }>;
  discs: Grid<{ c: Vec; r: number }>;
  real: Grid<Vec[]>;
  open: Grid<Vec[]>;
  anchors: Grid<Vec>;
  zones: Grid<{ kind: ZoneKind; poly: Vec[] }>;
  station: Vec;
}

function buildWorld(map: MapData, blocks: Block[], landuse: LanduseData): World {
  const nodes = new Map(map.roads.nodes.map((n) => [n.id, n]));
  const segs = new Grid<Seg>();
  const fronts = new Grid<{ a: Vec; b: Vec; hw: number; major: boolean }>();
  const degree = new Map<number, number>();
  const widest = new Map<number, number>();
  const addSeg = (a: Vec, b: Vec, r: number) => segs.add({ a, b, r }, boxOf([a, b], r));
  for (const e of map.roads.edges) {
    const a = nodes.get(e.a), b = nodes.get(e.b);
    if (!a || !b) continue;
    const hw = ROAD_WIDTH[e.cls] / 2 + SIDEWALK_M;
    addSeg(a, b, hw + INSET_M);
    if (e.cls !== 'service') fronts.add({ a, b, hw, major: e.cls === 'primary' || e.cls === 'secondary' }, boxOf([a, b], hw + FACING_SLACK_M));
    for (const id of [e.a, e.b]) {
      degree.set(id, (degree.get(id) ?? 0) + 1);
      widest.set(id, Math.max(widest.get(id) ?? 0, ROAD_WIDTH[e.cls]));
    }
  }
  for (const l of map.lines) {
    if (l.kind === 'coast') continue;
    const r = l.kind === 'rail' ? RAIL_BUFFER_M : MOTORWAY_HALF_M + SIDEWALK_M;
    for (let i = 0; i + 1 < l.pts.length; i++) addSeg(l.pts[i]!, l.pts[i + 1]!, r + INSET_M);
  }
  const discs = new Grid<{ c: Vec; r: number }>();
  for (const [id, d] of degree) {
    if (d < 3) continue;
    const c = nodes.get(id)!;
    const r = widest.get(id)! / 2 + JUNCTION_EXTRA_M + INSET_M;
    discs.add({ c, r }, boxOf([c], r));
  }
  const real = new Grid<Vec[]>();
  for (const b of map.buildings) {
    if (b.kind !== 'real') continue;
    real.add(b.pts, boxOf(b.pts, REAL_MARGIN_M));
  }
  const open = new Grid<Vec[]>();
  for (const p of [...map.areas.map((a) => a.poly), ...landuse.open]) if (p.length >= 3) open.add(p, boxOf(p, OPEN_MARGIN_M));
  const anchors = new Grid<Vec>();
  for (const b of blocks) for (const a of b.anchors) anchors.add(a, boxOf([a], ANCHOR_CLEAR_M));
  const zones = new Grid<{ kind: ZoneKind; poly: Vec[] }>();
  for (const z of landuse.zones) if (z.poly.length >= 3) zones.add(z, boxOf(z.poly));
  return { segs, fronts, discs, real, open, anchors, zones, station: { x: map.hotZone.x, y: map.hotZone.y } };
}

// ---- per block ----

function seedOf(c: Vec, seed: number): number {
  let h = (2166136261 ^ seed) >>> 0;
  for (const v of [Math.round(c.x), Math.round(c.y)]) {
    h = Math.imul(h ^ (v & 0xffff), 16777619);
    h = Math.imul(h ^ ((v >>> 16) & 0xffff), 16777619);
  }
  return h >>> 0;
}

/** Step 2: the landuse zone overlapping most of the block (polygon-clipping); none -> residential. */
function zoneOf(b: Block, w: World, stats: FillStats): ZoneKind {
  const bg: Geom = [ring(b.poly), ...b.holes.map(ring)];
  let best: ZoneKind = 'residential', bestA = 0;
  for (const z of w.zones.query(boxOf(b.poly))) {
    let a: number;
    try {
      a = multiArea(polygonClipping.intersection(bg, [ring(z.poly)]));
    } catch {
      stats.clipFallbacks++;
      a = inPoly(b.interiorPoint, z.poly) ? b.area : 0;
    }
    if (a > bestA) { bestA = a; best = z.kind; }
  }
  return best;
}

/** Block minus green/water areas and open spaces (the step-1 subtraction); its area is the coverage cap's base. */
function fillableArea(b: Block, opens: Vec[][], stats: FillStats): number {
  if (opens.length === 0) return b.area;
  try {
    return multiArea(polygonClipping.difference([ring(b.poly), ...b.holes.map(ring)], ...opens.map((o): Geom => [ring(o)])));
  } catch {
    stats.clipFallbacks++;
    return b.area;
  }
}

/** The last house of a row still open on its right: its right wall (front, back), direction and depth. */
interface Row { fr: Vec; br: Vec; u: Vec; d: number }
/** A row follows the frontage round gentle curves only; past this bend the next house starts a fresh footprint. */
const ROW_BEND_MAX = (10 * Math.PI) / 180;

interface Cand { type: GenType; w: number; d: number; setback: number; levels: number; lShape: null | { nw: number; nd: number; mirror: boolean } }

function draw(rng: Rng, type: GenType, setback?: number): Cand {
  const s = SIZE[type];
  const w = uni(rng, s.w), d = uni(rng, s.d);
  const lShape = type === 'detached' && rng.next() < L_SHAPE_SHARE
    ? { nw: w * uni(rng, [0.35, 0.5]), nd: d * uni(rng, [0.35, 0.5]), mirror: rng.next() < 0.5 } : null;
  return { type, w, d, setback: setback ?? uni(rng, s.setback), levels: weighted(rng, LEVELS[type]), lShape };
}

/** Footprint in world coordinates: front edge centred on `p`, `u` along the street, `n` into the block. */
function footprint(c: Cand, p: Vec, u: Vec, n: Vec): Vec[] {
  const s = Math.max(c.setback, INSET_M);
  const hw = c.w / 2;
  let local: [number, number][] = [[-hw, 0], [hw, 0], [hw, c.d], [-hw, c.d]];
  if (c.lShape) {
    const { nw, nd, mirror } = c.lShape;
    local = [[-hw, 0], [hw, 0], [hw, c.d - nd], [hw - nw, c.d - nd], [hw - nw, c.d], [-hw, c.d]];
    if (mirror) local = local.map(([x, y]): [number, number] => [-x, y]).reverse();
  }
  return local.map(([x, y]) => ({ x: r1(p.x + u.x * x + n.x * (s + y)), y: r1(p.y + u.y * x + n.y * (s + y)) }));
}

/**
 * The next house of a terrace run or attached row, built on the previous one's side wall: its left wall IS the
 * previous right wall (the same rounded vertices), so the two share a party wall exactly whatever the rounding. The
 * row therefore keeps the first house's setback and depth. Null when the frontage bends more than ROW_BEND_MAX here.
 */
function rowFootprint(c: Cand, prev: Row, u: Vec): Vec[] | null {
  if (prev.u.x * u.x + prev.u.y * u.y < Math.cos(ROW_BEND_MAX)) return null;
  const fl = prev.fr, bl = prev.br;
  return [fl, { x: r1(fl.x + u.x * c.w), y: r1(fl.y + u.y * c.w) }, { x: r1(bl.x + u.x * c.w), y: r1(bl.y + u.y * c.w) }, bl];
}

/** `rowFootprint`'s clearance: the quad inset CLEAR_INSET_M at its sides and front, grown by the back gap. */
function rowClearance(fp: Vec[], d: number): Vec[] {
  const [fl, fr, br, bl] = fp as [Vec, Vec, Vec, Vec];
  const unit = (a: Vec, b: Vec) => { const L = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / L, y: (b.y - a.y) / L }; };
  const s = unit(fl, fr), dl = unit(fl, bl), dr = unit(fr, br);
  const e = CLEAR_INSET_M, back = 2 * Math.sqrt(d);
  return [
    { x: fl.x + s.x * e + dl.x * e, y: fl.y + s.y * e + dl.y * e }, { x: fr.x - s.x * e + dr.x * e, y: fr.y - s.y * e + dr.y * e },
    { x: br.x - s.x * e + dr.x * back, y: br.y - s.y * e + dr.y * back }, { x: bl.x + s.x * e + dl.x * back, y: bl.y + s.y * e + dl.y * back },
  ];
}

/** The footprint grown by half the side gap on each side and the back gap behind: what must stay clear of neighbours. */
function clearance(c: Cand, p: Vec, u: Vec, n: Vec): Vec[] {
  const s = Math.max(c.setback, INSET_M);
  const side = (SIZE[c.type].sideGap ? (SIDE_GAP_FACTOR * Math.sqrt(c.w)) / 2 : 0) - CLEAR_INSET_M;
  const back = 2 * Math.sqrt(c.d);
  const hw = c.w / 2 + side;
  const local: [number, number][] = [[-hw, CLEAR_INSET_M], [hw, CLEAR_INSET_M], [hw, c.d + back], [-hw, c.d + back]];
  return local.map(([x, y]) => ({ x: p.x + u.x * x + n.x * (s + y), y: p.y + u.y * x + n.y * (s + y) }));
}

export interface FillStats {
  blocks: number;
  filled: number;
  dense: number;
  byZone: Record<ZoneKind, number>;
  clipFallbacks: number;
}

/** A road-facing stretch of a block ring: consecutive edges, walked by arc length. */
interface Frontage { pts: Vec[]; len: number[]; total: number; major: boolean }

function frontages(b: Block, w: World): Frontage[] {
  const out: Frontage[] = [];
  for (const r of [b.poly, ...b.holes]) {
    const nE = r.length;
    const facing: (null | { major: boolean })[] = [];
    for (let i = 0; i < nE; i++) {
      const a = r[i]!, c = r[(i + 1) % nE]!;
      const m = { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 };
      let hit = false, major = false;
      for (const s of w.fronts.query(boxOf([m]))) {
        if (segPointDist(m, s.a, s.b) <= s.hw + FACING_SLACK_M) { hit = true; major ||= s.major; }
      }
      facing.push(hit ? { major } : null);
    }
    // start the walk right after a non-facing edge if there is one, else at the vertex nearest a junction
    let start = facing.findIndex((f, i) => f && !facing[(i - 1 + nE) % nE]);
    if (start < 0) {
      if (facing.every((f) => !f)) continue;
      let bd = Infinity;
      start = 0;
      r.forEach((v, i) => {
        for (const d of w.discs.query(boxOf([v], 30))) {
          const dd = Math.hypot(v.x - d.c.x, v.y - d.c.y);
          if (dd < bd) { bd = dd; start = i; }
        }
      });
    }
    let cur: Frontage | null = null;
    for (let k = 0; k < nE; k++) {
      const i = (start + k) % nE;
      const f = facing[i];
      if (!f) { cur = null; continue; }
      const a = r[i]!, c = r[(i + 1) % nE]!;
      if (!cur) {
        cur = { pts: [a], len: [], total: 0, major: false };
        out.push(cur);
      }
      cur.pts.push(c);
      const L = Math.hypot(c.x - a.x, c.y - a.y);
      cur.len.push(L);
      cur.total += L;
      cur.major ||= f.major;
    }
  }
  return out;
}

/** Point and unit direction at arc length `s` along a frontage. */
function at(f: Frontage, s: number): { p: Vec; u: Vec } | null {
  let acc = 0;
  for (let i = 0; i < f.len.length; i++) {
    const L = f.len[i]!;
    if (s <= acc + L || i === f.len.length - 1) {
      if (L === 0) { acc += L; continue; }
      const a = f.pts[i]!, b = f.pts[i + 1]!;
      const t = Math.max(0, Math.min(1, (s - acc) / L));
      return { p: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, u: { x: (b.x - a.x) / L, y: (b.y - a.y) / L } };
    }
    acc += L;
  }
  return null;
}

function fillBlock(b: Block, w: World, seed: number, stats: FillStats): MapBuilding[] {
  const rng = makeRng(seedOf(b.centroid, seed));
  const bbox = boxOf(b.poly);
  const opens = w.open.query(bbox);
  const base = fillableArea(b, opens, stats);
  if (base < MIN_FILL_AREA_M2) return [];
  const zone = zoneOf(b, w, stats);
  stats.byZone[zone]++;
  const fr = frontages(b, w);
  const nearStation = (p: Vec) => Math.hypot(p.x - w.station.x, p.y - w.station.y) <= DENSE_STATION_M;
  const dense = zone === 'commercial' || zone === 'retail' || fr.some((f) => f.major && f.pts.some(nearStation));
  if (dense) stats.dense++;
  const type = weighted(rng, TYPE_TABLE[zone === 'industrial' ? 'industrial' : zone === 'residential' ? (dense ? 'dense' : 'periphery') : 'shops']);
  const cap = (dense ? COVERAGE.dense : COVERAGE.periphery) * base;
  let covered = w.real.query(bbox).filter((r) => pointInBlock(b, centroid(r))).reduce((s, r) => s + area(r), 0);
  const rings = [b.poly, ...b.holes];
  const blockSetback = type === 'attached' ? uni(rng, SIZE.attached.setback) : undefined;

  const placed: Vec[][] = [];
  const out: MapBuilding[] = [];
  const ok = (fp: Vec[], clear: Vec[]): boolean => {
    const box = boxOf(fp);
    if (area(fp) < MIN_BUILDING_M2) return false;
    for (const v of fp) if (!pointInBlock(b, v)) return false;
    for (const r of rings) {
      for (let i = 0; i < r.length; i++) if (polySegDist(fp, r[i]!, r[(i + 1) % r.length]!) < INSET_M) return false;
    }
    for (const s of w.segs.query(boxOf(fp, 20))) if (polySegDist(fp, s.a, s.b) < s.r) return false;
    for (const d of w.discs.query(box)) if (polyPointDist(fp, d.c) < d.r) return false;
    for (const a of w.anchors.query(box)) if (polyPointDist(fp, a) < ANCHOR_CLEAR_M) return false;
    for (const o of opens) if (polyDist(fp, o) < OPEN_MARGIN_M) return false;
    for (const r of w.real.query(box)) if (polyDist(fp, r) < REAL_MARGIN_M) return false;
    const cbox = boxOf(clear);
    for (const q of placed) {
      const qb = boxOf(q);
      if (qb[0] > cbox[2] || qb[2] < cbox[0] || qb[1] > cbox[3] || qb[3] < cbox[1]) continue;
      // gaps: the clearance (inset CLEAR_INSET_M where a type has no side gap); party walls: touching passes, any
      // positive-area overlap fails
      if (polyDist(clear, q) === 0 || (polyDist(fp, q) === 0 && overlapArea(fp, q) > OVERLAP_EPS_M2)) return false;
    }
    return true;
  };

  for (const f of fr) {
    if (covered > cap) break;
    let c = 0;
    let terraceLeft = 0;
    let terraceSetback = 0;
    const next = (): Cand => {
      if (type === 'terrace') {
        if (terraceLeft <= 0) { terraceLeft = Math.round(uni(rng, TERRACE_RUN)); terraceSetback = uni(rng, SIZE.terrace.setback); }
        return draw(rng, type, terraceSetback);
      }
      return draw(rng, type, blockSetback);
    };
    let cand = next();
    let fails = 0;
    let row: Row | null = null;
    while (c + cand.w / 2 <= f.total && covered <= cap) {
      const pu = at(f, c + cand.w / 2);
      if (!pu) break;
      const { p, u } = pu;
      // Step 6: no probe near a junction (the footprint test also keeps every vertex out of the disc)
      const nearJunction = w.discs.query(boxOf([p])).some((d) => Math.hypot(p.x - d.c.x, p.y - d.c.y) < d.r);
      let n: Vec = { x: -u.y, y: u.x };
      if (!pointInBlock(b, { x: p.x + n.x, y: p.y + n.y })) n = { x: u.y, y: -u.x };
      const chained: Vec[] | null = row && !nearJunction ? rowFootprint(cand, row, u) : null;
      const fp: Vec[] | null = nearJunction ? null : chained ?? footprint(cand, p, u, n);
      if (fp && ok(fp, chained ? rowClearance(fp, row!.d) : clearance(cand, p, u, n))) {
        const d: number = chained ? row!.d : cand.d;
        placed.push(fp);
        out.push({ pts: fp, levels: cand.levels, kind: KIND[cand.type] });
        covered += area(fp);
        const attachedRun = type === 'attached' || (type === 'terrace' && --terraceLeft > 0);
        c += cand.w + (attachedRun ? 0 : SIDE_GAP_FACTOR * Math.sqrt(cand.w));
        // footprint() and rowFootprint() both list front-left, front-right, back-right, back-left first
        row = attachedRun ? { fr: fp[1]!, br: fp[2]!, u, d } : null;
        cand = next();
        fails = 0;
      } else {
        row = null;
        if (type === 'terrace') terraceLeft = 0; // a broken row starts a new run
        c += PROBE_STEP_M;
        if (++fails % REDRAW_AFTER === 0) cand = next();
      }
    }
  }
  return out;
}

/** Generated buildings only (real ones stay in `map.buildings`), in block order. */
export function fillBlocks(map: MapData, blocks: Block[], landuse: LanduseData, seed = 0): MapBuilding[] {
  return fillBlocksWithStats(map, blocks, landuse, seed).buildings;
}

export function fillBlocksWithStats(map: MapData, blocks: Block[], landuse: LanduseData, seed = 0): { buildings: MapBuilding[]; stats: FillStats } {
  const w = buildWorld(map, blocks, landuse);
  const stats: FillStats = { blocks: blocks.length, filled: 0, dense: 0, byZone: { residential: 0, commercial: 0, retail: 0, industrial: 0 }, clipFallbacks: 0 };
  const buildings: MapBuilding[] = [];
  for (const b of blocks) {
    const got = fillBlock(b, w, seed, stats);
    if (got.length) stats.filled++;
    buildings.push(...got);
  }
  return { buildings, stats };
}
