import polygonClipping from 'polygon-clipping';
import type { Geom, MultiPolygon, Pair, Ring } from 'polygon-clipping';
import { ROAD_WIDTH, WALKER_RADIUS, ZONE_REACH_M } from '@mg/shared';
import { isFreeCircle, loadBlocks, loadGameMap, pointInBlock, zoneAt } from '@mg/shared';
import type { BlockIndex, GameMap } from '@mg/shared';
import type { Block, MapData, Vec } from '@mg/shared';

const SIDEWALK_M = 3;
const MIN_AREA_M2 = 600;
const SAMPLE_STEP_M = 5;
const NAME_RADIUS_M = 15;
const NEIGHBOUR_GAP_M = 24;
/**
 * Blocks up to this far apart are also neighbours when the shortest line between them crosses a
 * barrier: a rail line, or a primary/secondary road (a dual-carriageway avenue such as Avenida
 * Santa Fe is two corridors wide, ~33 m, and would otherwise split the city in two).
 */
const BARRIER_GAP_M = 40;
const BARRIER_ROADS: ReadonlySet<string> = new Set(['primary', 'secondary']);
const OCTAGON_SIDES = 8;
/** Anchors: standable curb points per block (defender posts, crew spawns). */
const ANCHOR_MAX = 6;
const ANCHOR_CLEAR_M = WALKER_RADIUS + 0.2;
/** Ring sample spacing, and the distances tried off each sample (nearest first, both sides of the edge). */
const ANCHOR_STEP_M = 2;
const ANCHOR_OFFSETS_M = [1.5, 3, 4.5, 6, 8, 10];
/** Farthest-point picking stops once the next pick would be closer than this to one already chosen. */
const ANCHOR_MIN_GAP_M = 8;
/** Fallback grid (a block with no candidate on its ring samples). */
const ANCHOR_SCAN_M = 1;

const round1 = (v: number): number => Math.round(v * 10) / 10;
/** Snap corridor vertices to 10 cm: float noise makes polygon-clipping's sweep line throw. */
const snap = (v: number): number => Math.round(v * 10) / 10;

function ringArea(r: Ring | Vec[]): number {
  let s = 0;
  const pts = (r as (Pair | Vec)[]).map((p) => (Array.isArray(p) ? { x: p[0], y: p[1] } : p));
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]!;
    const b = pts[j]!;
    s += b.x * a.y - a.x * b.y;
  }
  return s / 2;
}

function corridors(map: MapData): Geom[] {
  const nodes = new Map(map.roads.nodes.map((n) => [n.id, n]));
  const out: Geom[] = [];
  const seen = new Set<number>();
  for (const e of map.roads.edges) {
    if (e.cls === 'service') continue;
    const a = nodes.get(e.a);
    const b = nodes.get(e.b);
    if (!a || !b) continue;
    const hw = ROAD_WIDTH[e.cls] / 2 + SIDEWALK_M;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len > 0) {
      const nx = (-dy / len) * hw;
      const ny = (dx / len) * hw;
      const r: Ring = [[a.x + nx, a.y + ny], [b.x + nx, b.y + ny], [b.x - nx, b.y - ny], [a.x - nx, a.y - ny]].map(([x, y]): Pair => [snap(x!), snap(y!)]);
      r.push(r[0]!);
      out.push([[r]]);
    }
    for (const n of [a, b]) {
      // one octagon per node, sized by the widest road meeting there
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      let w = 0;
      for (const o of map.roads.edges) {
        if ((o.a === n.id || o.b === n.id) && o.cls !== 'service') w = Math.max(w, ROAD_WIDTH[o.cls] / 2 + SIDEWALK_M);
      }
      const r: Ring = [];
      for (let k = 0; k < OCTAGON_SIDES; k++) {
        const t = ((k + 0.5) / OCTAGON_SIDES) * 2 * Math.PI;
        r.push([snap(n.x + Math.cos(t) * w), snap(n.y + Math.sin(t) * w)]);
      }
      r.push(r[0]!);
      out.push([[r]]);
    }
  }
  return out;
}

function polyCentroid(poly: Vec[]): Vec {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const p = poly[i]!;
    const q = poly[j]!;
    const f = q.x * p.y - p.x * q.y;
    a += f;
    cx += (p.x + q.x) * f;
    cy += (p.y + q.y) * f;
  }
  if (a === 0) return { x: poly[0]!.x, y: poly[0]!.y };
  return { x: round1(cx / (3 * a)), y: round1(cy / (3 * a)) };
}

function segPointDist(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function segsCross(a: Vec, b: Vec, c: Vec, d: Vec): boolean {
  const o = (p: Vec, q: Vec, r: Vec) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
}

function segSegDist(a: Vec, b: Vec, c: Vec, d: Vec): number {
  if (segsCross(a, b, c, d)) return 0;
  return Math.min(segPointDist(a, c, d), segPointDist(b, c, d), segPointDist(c, a, b), segPointDist(d, a, b));
}

/** Closest pair of points between two polygon outlines (exact for non-crossing edges). */
function closestPoints(p: Vec[], q: Vec[]): { d: number; a: Vec; b: Vec } {
  let best = { d: Infinity, a: p[0]!, b: q[0]! };
  const proj = (x: Vec, s: Vec, t: Vec): Vec => {
    const dx = t.x - s.x;
    const dy = t.y - s.y;
    const l2 = dx * dx + dy * dy;
    const u = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((x.x - s.x) * dx + (x.y - s.y) * dy) / l2));
    return { x: s.x + u * dx, y: s.y + u * dy };
  };
  const consider = (a: Vec, b: Vec): void => {
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (d < best.d) best = { d, a, b };
  };
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!;
    const b = p[(i + 1) % p.length]!;
    for (let j = 0; j < q.length; j++) {
      const c = q[j]!;
      const d = q[(j + 1) % q.length]!;
      consider(a, proj(a, c, d));
      consider(proj(c, a, b), c);
    }
  }
  return best;
}

/** Barrier segments: rail lines and primary/secondary road edges. */
function barriers(map: MapData): [Vec, Vec][] {
  const out: [Vec, Vec][] = [];
  for (const l of map.lines) {
    if (l.kind !== 'rail') continue;
    for (let i = 0; i + 1 < l.pts.length; i++) out.push([l.pts[i]!, l.pts[i + 1]!]);
  }
  const nodes = new Map(map.roads.nodes.map((n) => [n.id, n]));
  for (const e of map.roads.edges) {
    if (!BARRIER_ROADS.has(e.cls)) continue;
    const a = nodes.get(e.a);
    const b = nodes.get(e.b);
    if (a && b) out.push([a, b]);
  }
  return out;
}

function polyGap(p: Vec[], q: Vec[], limit: number): boolean {
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!;
    const b = p[(i + 1) % p.length]!;
    for (let j = 0; j < q.length; j++) {
      if (segSegDist(a, b, q[j]!, q[(j + 1) % q.length]!) <= limit) return true;
    }
  }
  return false;
}

function bbox(poly: Vec[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}

function distToRings(p: Vec, rings: Vec[][]): number {
  let d = Infinity;
  for (const r of rings)
    for (let i = 0; i < r.length; i++) d = Math.min(d, segPointDist(p, r[i]!, r[(i + 1) % r.length]!));
  return d;
}

/** Best grid sample (coarse then fine) by clearance from every edge: a pole-of-inaccessibility approximation. */
function findInteriorPoint(b: Block): Vec {
  const rings = [b.poly, ...b.holes];
  const score = (p: Vec) => (pointInBlock(b, p) ? distToRings(p, rings) : -1);
  let best = b.centroid;
  let bestS = score(best);
  const bx = bbox(b.poly);
  const scan = (x0: number, x1: number, y0: number, y1: number, n: number) => {
    for (let i = 0; i <= n; i++)
      for (let j = 0; j <= n; j++) {
        const p = { x: round1(x0 + ((x1 - x0) * i) / n), y: round1(y0 + ((y1 - y0) * j) / n) };
        const s = score(p);
        if (s > bestS) { best = p; bestS = s; }
      }
  };
  scan(bx.minX, bx.maxX, bx.minY, bx.maxY, 24);
  const r = Math.max(bx.maxX - bx.minX, bx.maxY - bx.minY) / 24;
  scan(best.x - r, best.x + r, best.y - r, best.y + r, 10);
  return best;
}

function nameBlocks(blocks: Block[], map: MapData): void {
  const nodes = new Map(map.roads.nodes.map((n) => [n.id, n]));
  const CELL = 50;
  type Seg = { a: Vec; b: Vec; name: string };
  const grid = new Map<string, Seg[]>();
  for (const e of map.roads.edges) {
    if (!e.name || e.cls === 'service') continue;
    const a = nodes.get(e.a);
    const b = nodes.get(e.b);
    if (!a || !b) continue;
    const seg: Seg = { a, b, name: e.name };
    const x0 = Math.floor((Math.min(a.x, b.x) - NAME_RADIUS_M) / CELL);
    const x1 = Math.floor((Math.max(a.x, b.x) + NAME_RADIUS_M) / CELL);
    const y0 = Math.floor((Math.min(a.y, b.y) - NAME_RADIUS_M) / CELL);
    const y1 = Math.floor((Math.max(a.y, b.y) + NAME_RADIUS_M) / CELL);
    for (let cx = x0; cx <= x1; cx++)
      for (let cy = y0; cy <= y1; cy++) {
        const k = `${cx},${cy}`;
        const l = grid.get(k);
        if (l) l.push(seg);
        else grid.set(k, [seg]);
      }
  }
  const used = new Map<string, number>();
  for (const blk of blocks) {
    type Acc = { len: number; samples: Vec[] };
    const acc = new Map<string, Acc>();
    const dirOf = new Map<string, Vec>();
    for (let i = 0; i < blk.poly.length; i++) {
      const a = blk.poly[i]!;
      const b = blk.poly[(i + 1) % blk.poly.length]!;
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const n = Math.max(1, Math.round(L / SAMPLE_STEP_M));
      for (let s = 0; s < n; s++) {
        const t = (s + 0.5) / n;
        const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
        let best = NAME_RADIUS_M;
        let bestSeg: Seg | null = null;
        for (const seg of grid.get(`${Math.floor(p.x / CELL)},${Math.floor(p.y / CELL)}`) ?? []) {
          const d = segPointDist(p, seg.a, seg.b);
          if (d < best || (d === best && bestSeg !== null && seg.name < bestSeg.name)) {
            best = d;
            bestSeg = seg;
          }
        }
        if (bestSeg) {
          const e = acc.get(bestSeg.name) ?? { len: 0, samples: [] };
          e.len += L / n;
          e.samples.push(p);
          acc.set(bestSeg.name, e);
          if (!dirOf.has(bestSeg.name)) dirOf.set(bestSeg.name, { x: bestSeg.b.x - bestSeg.a.x, y: bestSeg.b.y - bestSeg.a.y });
        }
      }
    }
    const ranked = [...acc.entries()].sort((x, y) => y[1].len - x[1].len || (x[0] < y[0] ? -1 : 1));
    let name: string;
    if (ranked.length >= 3) {
      // "<main> entre <A> y <B>": the longest street plus the cross streets nearest its two ends
      const [main, mainAcc] = ranked[0]!;
      const d = dirOf.get(main)!;
      const dl = Math.hypot(d.x, d.y) || 1;
      const proj = (p: Vec) => (p.x * d.x + p.y * d.y) / dl;
      const mean = (a: Acc) => a.samples.reduce((s, p) => s + proj(p), 0) / a.samples.length;
      void mainAcc;
      const others = ranked.slice(1).map(([n, a]) => ({ n, m: mean(a) }));
      const lo = others.reduce((x, y) => (y.m < x.m || (y.m === x.m && y.n < x.n) ? y : x));
      const rest = others.filter((o) => o !== lo);
      const hi = rest.reduce((x, y) => (y.m > x.m || (y.m === x.m && y.n < x.n) ? y : x));
      name = `${main} entre ${lo.n} y ${hi.n}`;
    } else if (ranked.length === 2) name = `${ranked[0]![0]} y ${ranked[1]![0]}`;
    else if (ranked.length === 1) name = ranked[0]![0];
    else name = `Manzana ${blk.id}`;
    blk.name = name;
  }
  // suffix only names that are still duplicated
  const count = new Map<string, number>();
  for (const b of blocks) count.set(b.name, (count.get(b.name) ?? 0) + 1);
  for (const b of blocks) {
    if ((count.get(b.name) ?? 0) < 2) continue;
    const c = (used.get(b.name) ?? 0) + 1;
    used.set(b.name, c);
    if (c > 1) b.name = `${b.name} (${c})`;
  }
}

const snapGeom = (g: MultiPolygon): MultiPolygon =>
  g.map((poly) => poly.map((ring) => ring.map(([x, y]): Pair => [snap(x), snap(y)])));

/** Pairwise tree union, re-snapping between levels: one big union trips polygon-clipping's sweep line. */
function unionAll(geoms: Geom[]): MultiPolygon {
  let level: MultiPolygon[] = geoms.map((g) => polygonClipping.union(g));
  while (level.length > 1) {
    const next: MultiPolygon[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const a = level[i]!;
      const b = level[i + 1];
      next.push(b ? snapGeom(polygonClipping.union(a, b)) : a);
    }
    level = next;
  }
  return level[0] ?? [];
}

/**
 * Turf blocks from the road corridors. Only `kind: 'real'` buildings count (here and in the anchors' collision map), so
 * rerunning on a map with generated houses reproduces blocks.json byte for byte (the server fingerprints that file).
 */
export function buildBlocks(input: MapData): Block[] {
  const map: MapData = { ...input, buildings: input.buildings.filter((b) => b.kind === 'real') };
  const boundary: Geom = [[[...map.boundary.map((p): Pair => [p.x, p.y]), [map.boundary[0]!.x, map.boundary[0]!.y]]]];
  const cor = corridors(map);
  const streets = unionAll(cor);
  const pieces = streets.length > 0 ? polygonClipping.difference(boundary, streets) : polygonClipping.union(boundary);

  const raw: { poly: Vec[]; holes: Vec[][]; area: number; centroid: Vec }[] = [];
  for (const piece of pieces) {
    const outer = piece[0];
    if (!outer) continue;
    const pts: Vec[] = outer.slice(0, -1).map(([x, y]) => ({ x: round1(x), y: round1(y) }));
    if (pts.length < 3) continue;
    const area = Math.abs(ringArea(pts));
    if (area < MIN_AREA_M2) continue;
    // polygon-clipping emits outer rings CCW; keep that.
    const holes: Vec[][] = [];
    let holeArea = 0;
    for (const h of piece.slice(1)) {
      const hp: Vec[] = h.slice(0, -1).map(([x, y]) => ({ x: round1(x), y: round1(y) }));
      const ha = Math.abs(ringArea(hp));
      if (hp.length >= 3 && ha >= MIN_AREA_M2) {
        holes.push(hp);
        holeArea += ha;
      }
    }
    raw.push({ poly: pts, holes, area: Math.round((area - holeArea) * 10) / 10, centroid: polyCentroid(pts) });
  }
  raw.sort((a, b) => a.centroid.y - b.centroid.y || a.centroid.x - b.centroid.x);
  const blocks: Block[] = raw.map((r, id) => ({
    id, poly: r.poly, centroid: r.centroid, area: r.area, holes: r.holes,
    interiorPoint: r.centroid, anchors: [], name: '', neighbours: [],
  }));
  for (const b of blocks) b.interiorPoint = findInteriorPoint(b);

  // neighbours: within NEIGHBOUR_GAP_M, or within BARRIER_GAP_M across a rail line / avenue
  const boxes = blocks.map((b) => bbox(b.poly));
  const bars = barriers(map);
  const crossesBarrier = (a: Vec, b: Vec): boolean => {
    const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x), minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
    return bars.some(([c, d]) =>
      Math.max(c.x, d.x) >= minX && Math.min(c.x, d.x) <= maxX && Math.max(c.y, d.y) >= minY && Math.min(c.y, d.y) <= maxY && segsCross(a, b, c, d));
  };
  const CELL = 100;
  const grid = new Map<string, number[]>();
  boxes.forEach((bx, i) => {
    for (let cx = Math.floor((bx.minX - BARRIER_GAP_M) / CELL); cx <= Math.floor((bx.maxX + BARRIER_GAP_M) / CELL); cx++)
      for (let cy = Math.floor((bx.minY - BARRIER_GAP_M) / CELL); cy <= Math.floor((bx.maxY + BARRIER_GAP_M) / CELL); cy++) {
        const k = `${cx},${cy}`;
        const l = grid.get(k);
        if (l) l.push(i);
        else grid.set(k, [i]);
      }
  });
  const sets = blocks.map(() => new Set<number>());
  for (const ids of grid.values()) {
    for (let x = 0; x < ids.length; x++)
      for (let y = x + 1; y < ids.length; y++) {
        const i = ids[x]!;
        const j = ids[y]!;
        if (sets[i]!.has(j)) continue;
        const a = boxes[i]!;
        const b = boxes[j]!;
        if (a.minX > b.maxX + BARRIER_GAP_M || b.minX > a.maxX + BARRIER_GAP_M) continue;
        if (a.minY > b.maxY + BARRIER_GAP_M || b.minY > a.maxY + BARRIER_GAP_M) continue;
        let near = polyGap(blocks[i]!.poly, blocks[j]!.poly, NEIGHBOUR_GAP_M);
        if (!near && bars.length > 0) {
          const c = closestPoints(blocks[i]!.poly, blocks[j]!.poly);
          near = c.d <= BARRIER_GAP_M && crossesBarrier(c.a, c.b);
        }
        if (near) {
          sets[i]!.add(j);
          sets[j]!.add(i);
        }
      }
  }
  blocks.forEach((b, i) => (b.neighbours = [...sets[i]!].sort((p, q) => p - q)));

  nameBlocks(blocks, map);
  addAnchors(blocks, map);
  return blocks;
}

/**
 * Up to ANCHOR_MAX standable points per block, spread around its curb: ring samples every ANCHOR_STEP_M, pushed off
 * the edge by the first ANCHOR_OFFSETS_M distance that gives a clear circle of ANCHOR_CLEAR_M whose zone is the block,
 * then farthest-point picks. A block with no such sample takes the clear zone point nearest its rings (1 m scan).
 * Deterministic: only fixed sample orders and 0.1 m rounding.
 */
function addAnchors(blocks: Block[], map: MapData): void {
  const gm = loadGameMap(map);
  const idx = loadBlocks({ blocks });
  for (const b of blocks) {
    const cands = ringCandidates(b, gm, idx);
    b.anchors = cands.length > 0 ? spread(cands) : fallbackAnchor(b, gm, idx);
  }
}

function standableIn(p: Vec, id: number, gm: GameMap, idx: BlockIndex): boolean {
  return zoneAt(idx, p) === id && isFreeCircle(gm, p, ANCHOR_CLEAR_M);
}

function ringCandidates(b: Block, gm: GameMap, idx: BlockIndex): Vec[] {
  const out: Vec[] = [];
  for (const ring of [b.poly, ...b.holes]) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const c = ring[(i + 1) % ring.length]!;
      const L = Math.hypot(c.x - a.x, c.y - a.y);
      if (L === 0) continue;
      const nx = -(c.y - a.y) / L;
      const ny = (c.x - a.x) / L;
      const n = Math.max(1, Math.round(L / ANCHOR_STEP_M));
      for (let s = 0; s < n; s++) {
        const t = (s + 0.5) / n;
        const e = { x: a.x + (c.x - a.x) * t, y: a.y + (c.y - a.y) * t };
        for (const side of [1, -1]) {
          for (const d of ANCHOR_OFFSETS_M) {
            const p = { x: round1(e.x + nx * d * side), y: round1(e.y + ny * d * side) };
            if (standableIn(p, b.id, gm, idx)) {
              out.push(p);
              break;
            }
          }
        }
      }
    }
  }
  return out;
}

/** Farthest-point picks from `cands` (first candidate first; ties keep the earlier one). */
function spread(cands: Vec[]): Vec[] {
  const chosen: Vec[] = [cands[0]!];
  const minD = cands.map((p) => Math.hypot(p.x - cands[0]!.x, p.y - cands[0]!.y));
  while (chosen.length < ANCHOR_MAX) {
    let bi = -1;
    let bd = ANCHOR_MIN_GAP_M;
    for (let i = 0; i < cands.length; i++) if (minD[i]! >= bd && (bi < 0 || minD[i]! > bd)) { bi = i; bd = minD[i]!; }
    if (bi < 0) break;
    const q = cands[bi]!;
    chosen.push(q);
    for (let i = 0; i < cands.length; i++) minD[i] = Math.min(minD[i]!, Math.hypot(cands[i]!.x - q.x, cands[i]!.y - q.y));
  }
  return chosen;
}

/** The standable zone point nearest the block's rings on a 1 m grid over its bbox grown by ZONE_REACH_M; [] if none. */
function fallbackAnchor(b: Block, gm: GameMap, idx: BlockIndex): Vec[] {
  const bx = bbox(b.poly);
  const rings = [b.poly, ...b.holes];
  let best: Vec | null = null;
  let bd = Infinity;
  for (let x = Math.floor(bx.minX - ZONE_REACH_M); x <= bx.maxX + ZONE_REACH_M; x += ANCHOR_SCAN_M)
    for (let y = Math.floor(bx.minY - ZONE_REACH_M); y <= bx.maxY + ZONE_REACH_M; y += ANCHOR_SCAN_M) {
      const p = { x, y };
      if (!standableIn(p, b.id, gm, idx)) continue;
      const d = pointInBlock(b, p) ? 0 : distToRings(p, rings);
      if (d < bd) { bd = d; best = p; }
    }
  return best ? [best] : [];
}
