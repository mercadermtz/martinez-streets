import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { test, expect } from 'vitest';
import polygonClipping from 'polygon-clipping';
import type { Pair } from 'polygon-clipping';
import type { Block, MapBuilding, MapData, Vec } from '@mg/shared';
import { ROAD_WIDTH, WALKER_RADIUS, inPoly, isFreeCircle, loadGameMap, pointInBlock } from '@mg/shared';
import { buildBlocks } from '../blocks';
import { fillBlocks } from '../fill';
import { parseLanduse } from '../landuse';
import type { LanduseJson } from '../landuse';

/** sha256 of shared/data/blocks.json recorded before Task 1 touched anything (the server fingerprints these bytes). */
const BLOCKS_SHA256 = 'fb55dd76cc73a6d6adc7a9b912e7d0d04237b4c2fb1ff0717a00241f90185688';
/** The v1 map (bare footprints) this task started from. */
const BASE_COMMIT = '1afc7b2';

const url = (f: string) => new URL(`../../../${f}`, import.meta.url);
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const mapFile = url('shared/data/martinez.json');
const v2 = JSON.parse(readFileSync(mapFile, 'utf8')) as MapData;
type V1 = { buildings: Vec[][] } & Omit<MapData, 'buildings' | 'version'>;
/** Null without git history (shallow clone, tarball): the v1 comparison test is then skipped, not failed obscurely. */
const v1 = ((): V1 | null => {
  try {
    const out = execSync(`git show ${BASE_COMMIT}:shared/data/martinez.json`, { cwd: new URL('.', import.meta.url), maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] });
    return JSON.parse(out.toString()) as V1;
  } catch {
    console.warn(`commit ${BASE_COMMIT} not in this checkout: skipping the v1 byte-stability test`);
    return null;
  }
})();
const blocks = (JSON.parse(readFileSync(url('shared/data/blocks.json'), 'utf8')) as { blocks: Block[] }).blocks;
const landuse = parseLanduse(JSON.parse(readFileSync(url('tools/osm/cache/martinez-landuse.json'), 'utf8')) as LanduseJson, v2.origin);
/** The fill's input: the v2 map with only its real buildings (the fill is a pure function of roads, real buildings, blocks, landuse). */
const base: MapData = { ...v2, buildings: v2.buildings.filter((b) => b.kind === 'real') };
const generated = v2.buildings.filter((b) => b.kind !== 'real');

const centroidOf = (pts: Vec[]): Vec => ({ x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length });

function segDist(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** 50 m bucket grid over anything with a bbox, padded by `pad`. */
function grid<T>(items: T[], box: (t: T) => [number, number, number, number], pad: number) {
  const C = 50;
  const cells = new Map<string, T[]>();
  for (const it of items) {
    const [x0, y0, x1, y1] = box(it);
    for (let cx = Math.floor((x0 - pad) / C); cx <= Math.floor((x1 + pad) / C); cx++)
      for (let cy = Math.floor((y0 - pad) / C); cy <= Math.floor((y1 + pad) / C); cy++) {
        const k = `${cx},${cy}`;
        const l = cells.get(k);
        if (l) l.push(it);
        else cells.set(k, [it]);
      }
  }
  return (p: Vec): T[] => cells.get(`${Math.floor(p.x / C)},${Math.floor(p.y / C)}`) ?? [];
}
const polyBox = (pts: Vec[]): [number, number, number, number] => [
  Math.min(...pts.map((p) => p.x)), Math.min(...pts.map((p) => p.y)), Math.max(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.y)),
];

test('blocks.json is unchanged', () => {
  expect(sha(readFileSync(url('shared/data/blocks.json')))).toBe(BLOCKS_SHA256);
});

test.skipIf(!v1)('v2 keeps every non-building field of the v1 map and every real footprint', () => {
  if (!v1) return;
  expect(v2.version).toBe(2);
  for (const k of ['origin', 'bounds', 'boundary', 'roads', 'areas', 'lines', 'labels', 'pois', 'hotZone'] as const) {
    expect(JSON.stringify(v2[k])).toBe(JSON.stringify(v1[k]));
  }
  expect(JSON.stringify(base.buildings.map((b) => b.pts))).toBe(JSON.stringify(v1.buildings));
  expect(base.buildings.every((b) => Number.isInteger(b.levels) && b.levels >= 1)).toBe(true);
});

test('buildBlocks on the v2 map reproduces blocks.json', () => {
  // written exactly as blocks-cli writes it
  expect(sha(JSON.stringify({ version: 1, blocks: buildBlocks(v2) }))).toBe(BLOCKS_SHA256);
}, 120_000);

test('every anchor stays standable', () => {
  const gm = loadGameMap(v2);
  const bad = blocks.flatMap((b) => b.anchors.filter((a) => !isFreeCircle(gm, a, WALKER_RADIUS + 0.2)));
  expect(bad).toEqual([]);
});

test('no generated building on roads, rail, green/water, open spaces or junctions; each inside its block', () => {
  expect(generated.length).toBeGreaterThan(0);
  const nodes = new Map(v2.roads.nodes.map((n) => [n.id, n]));
  type Seg = { a: Vec; b: Vec; r: number };
  const segs: Seg[] = [];
  const degree = new Map<number, number>();
  const widest = new Map<number, number>();
  for (const e of v2.roads.edges) {
    const a = nodes.get(e.a), b = nodes.get(e.b);
    if (!a || !b) continue;
    segs.push({ a, b, r: ROAD_WIDTH[e.cls] / 2 + 3 });
    for (const id of [e.a, e.b]) {
      degree.set(id, (degree.get(id) ?? 0) + 1);
      widest.set(id, Math.max(widest.get(id) ?? 0, ROAD_WIDTH[e.cls]));
    }
  }
  for (const l of v2.lines) {
    if (l.kind !== 'rail') continue;
    for (let i = 0; i + 1 < l.pts.length; i++) segs.push({ a: l.pts[i]!, b: l.pts[i + 1]!, r: 6 });
  }
  const discs = [...degree].filter(([, d]) => d >= 3).map(([id]) => ({ c: nodes.get(id)!, r: widest.get(id)! / 2 + 6 }));
  const polys = [...v2.areas.map((a) => a.poly), ...landuse.open];
  const segAt = grid(segs, (s) => [Math.min(s.a.x, s.b.x), Math.min(s.a.y, s.b.y), Math.max(s.a.x, s.b.x), Math.max(s.a.y, s.b.y)], 15);
  const discAt = grid(discs, (d) => [d.c.x, d.c.y, d.c.x, d.c.y], 15);
  const polyAt = grid(polys, polyBox, 0);
  const blockAtP = grid(blocks, (b) => polyBox(b.poly), 0);

  const bad: string[] = [];
  for (const g of generated) {
    const samples = [...g.pts, centroidOf(g.pts)];
    const home = blockAtP(centroidOf(g.pts)).find((b) => pointInBlock(b, centroidOf(g.pts)));
    for (const p of samples) {
      const where = `${g.kind} at ${p.x},${p.y}`;
      if (segAt(p).some((s) => segDist(p, s.a, s.b) < s.r)) bad.push(`road/rail: ${where}`);
      if (discAt(p).some((d) => Math.hypot(p.x - d.c.x, p.y - d.c.y) < d.r)) bad.push(`junction: ${where}`);
      if (polyAt(p).some((poly) => inPoly(p, poly))) bad.push(`green/water/open: ${where}`);
      if (!home || !pointInBlock(home, p)) bad.push(`outside its block: ${where}`);
    }
  }
  expect(bad.slice(0, 20)).toEqual([]);
});

test('station square density matches the mock-up (557 +- 25 %)', () => {
  const hz = v2.hotZone;
  const n = generated.filter((g) => {
    const c = centroidOf(g.pts);
    return Math.abs(c.x - hz.x) <= 260 && Math.abs(c.y - hz.y) <= 260;
  }).length;
  console.log('generated in the 520 m station square:', n);
  expect(n).toBeGreaterThanOrEqual(418);
  expect(n).toBeLessThanOrEqual(696);
});

test('the committed map is the current fill; deterministic; a changed block reshuffles only itself', () => {
  const a = fillBlocks(base, blocks, landuse);
  expect(JSON.stringify(a)).toBe(JSON.stringify(generated));
  expect(JSON.stringify(fillBlocks(base, blocks, landuse))).toBe(JSON.stringify(a));

  // shrink the block nearest the station by 10 % about its centroid
  const hz = v2.hotZone;
  const target = [...blocks].sort((p, q) => Math.hypot(p.centroid.x - hz.x, p.centroid.y - hz.y) - Math.hypot(q.centroid.x - hz.x, q.centroid.y - hz.y))[0]!;
  const shrink = (v: Vec): Vec => ({ x: target.centroid.x + (v.x - target.centroid.x) * 0.9, y: target.centroid.y + (v.y - target.centroid.y) * 0.9 });
  const changed = blocks.map((b) => (b === target ? { ...b, poly: b.poly.map(shrink), holes: b.holes.map((h) => h.map(shrink)) } : b));
  const c = fillBlocks(base, changed, landuse);
  const inTarget = (g: MapBuilding) => pointInBlock(target, centroidOf(g.pts));
  expect(JSON.stringify(c.filter((g) => !inTarget(g)))).toBe(JSON.stringify(a.filter((g) => !inTarget(g))));
  expect(JSON.stringify(c.filter(inTarget))).not.toBe(JSON.stringify(a.filter(inTarget)));
}, 120_000);

test('generated buildings: kinds, levels, minimum area', () => {
  const area = (pts: Vec[]) => Math.abs(pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]!; return s + p.x * q.y - q.x * p.y; }, 0)) / 2;
  const kinds = new Map<string, number>();
  for (const g of generated) {
    kinds.set(g.kind, (kinds.get(g.kind) ?? 0) + 1);
    expect(area(g.pts)).toBeGreaterThanOrEqual(39.5); // 40 m2 before 0.1 m rounding
    expect(g.levels).toBeGreaterThanOrEqual(1);
    expect(g.levels).toBeLessThanOrEqual(6);
  }
  console.log('generated per kind:', Object.fromEntries(kinds), 'total', generated.length);
  expect([...kinds.keys()].every((k) => ['house', 'terrace', 'attached', 'apartments', 'shed'].includes(k))).toBe(true);
});

function polyGap(p: Vec[], q: Vec[]): number {
  let d = Infinity;
  for (let i = 0; i < p.length; i++)
    for (let j = 0; j < q.length; j++) {
      const a = p[i]!, b = p[(i + 1) % p.length]!, c = q[j]!, e = q[(j + 1) % q.length]!;
      d = Math.min(d, segDist(a, c, e), segDist(b, c, e), segDist(c, a, b), segDist(e, a, b));
    }
  return d;
}
const ringOf = (pts: Vec[]): Pair[] => [...pts.map((p): Pair => [p.x, p.y]), [pts[0]!.x, pts[0]!.y]];
const overlap = (p: Vec[], q: Vec[]) =>
  polygonClipping.intersection([ringOf(p)], [ringOf(q)]).reduce((s, poly) => s + poly.reduce((t, r, i) => {
    let a = 0;
    for (let k = 0; k + 1 < r.length; k++) a += r[k]![0] * r[k + 1]![1] - r[k + 1]![0] * r[k]![1];
    return t + (i === 0 ? 1 : -1) * Math.abs(a / 2);
  }, 0), 0);

test('terrace and attached rows share party walls (spec step 5: no side gap)', () => {
  const hz = v2.hotZone;
  const rows = generated.filter((g) => g.kind === 'terrace' || g.kind === 'attached');
  const near = grid(rows, (g) => polyBox(g.pts), 1);
  const inSquare = rows.filter((g) => {
    const c = centroidOf(g.pts);
    return Math.abs(c.x - hz.x) <= 260 && Math.abs(c.y - hz.y) <= 260;
  });
  const touching = inSquare.filter((g) => near(centroidOf(g.pts)).some((o) => o !== g && o.kind === g.kind && polyGap(g.pts, o.pts) <= 0.05));
  console.log(`terrace/attached in the station square: ${touching.length}/${inSquare.length} touch a same-kind neighbour`);
  expect(inSquare.length).toBeGreaterThan(20);
  expect(touching.length / inSquare.length).toBeGreaterThanOrEqual(0.8);
});

test('no two footprints overlap with positive area (generated vs generated and vs real)', () => {
  const all = v2.buildings;
  const boxes = all.map((b) => polyBox(b.pts));
  const at = grid(all.map((_, i) => i), (i) => boxes[i]!, 0);
  const bad: string[] = [];
  all.forEach((b, i) => {
    if (b.kind === 'real') return;
    const [x0, y0, x1, y1] = boxes[i]!;
    const seen = new Set<number>();
    for (const p of [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x0, y: y1 }, { x: x1, y: y1 }])
      for (const j of at(p)) {
        if (j === i || seen.has(j) || (all[j]!.kind !== 'real' && j < i)) continue;
        seen.add(j);
        const o = boxes[j]!;
        if (o[0] >= x1 || o[2] <= x0 || o[1] >= y1 || o[3] <= y0) continue;
        if (overlap(b.pts, all[j]!.pts) > 1e-6) bad.push(`${b.kind} ${i} x ${all[j]!.kind} ${j}`);
      }
  });
  expect(bad.slice(0, 20)).toEqual([]);
});

test('martinez.json stays under 5 MB', () => {
  expect(statSync(mapFile).size).toBeLessThan(5_000_000);
});
