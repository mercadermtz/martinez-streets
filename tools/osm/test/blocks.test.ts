import { readFileSync } from 'node:fs';
import { test, expect } from 'vitest';
import type { MapData, RoadClass } from '@mg/shared';
import { loadBlocks, blockAt, pointInBlock, zoneAt, isFreeCircle, isSolid, loadGameMap, WALKER_RADIUS } from '@mg/shared';
import { buildBlocks } from '../blocks';

/** 3x3 grid of roads at 0/100/200 (both axes); boundary = the outer square. */
function gridMap(size = 100): MapData {
  const nodes: MapData['roads']['nodes'] = [];
  const edges: MapData['roads']['edges'] = [];
  const names = ['A', 'B', 'C'];
  const at = (i: number) => i * size;
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) nodes.push({ id: j * 3 + i, x: at(i), y: at(j) });
  let eid = 0;
  const cls: RoadClass = 'residential';
  for (let j = 0; j < 3; j++)
    for (let i = 0; i < 2; i++) edges.push({ id: eid++, a: j * 3 + i, b: j * 3 + i + 1, oneway: false, cls, name: `H${names[j]}` });
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 2; j++) edges.push({ id: eid++, a: j * 3 + i, b: (j + 1) * 3 + i, oneway: false, cls, name: `V${names[i]}` });
  const e = at(2);
  return {
    version: 2,
    origin: { lat: 0, lon: 0 },
    bounds: { minX: 0, minY: 0, maxX: e, maxY: e },
    boundary: [{ x: 0, y: 0 }, { x: e, y: 0 }, { x: e, y: e }, { x: 0, y: e }],
    roads: { nodes, edges },
    buildings: [], areas: [], lines: [], labels: [], pois: [],
    hotZone: { x: 0, y: 0, r: 1 },
  };
}

test('3x3 road grid gives 4 blocks with cross-street neighbours and street names', () => {
  const bs = buildBlocks(gridMap());
  expect(bs.length).toBe(4);
  expect(bs.map((b) => b.id)).toEqual([0, 1, 2, 3]);
  // sorted by centroid y then x: 0=(SW) 1=(SE) 2=(NW) 3=(NE)
  expect(bs[0]!.centroid.x).toBeLessThan(bs[1]!.centroid.x);
  expect(bs[2]!.centroid.y).toBeGreaterThan(bs[0]!.centroid.y);
  // 24 m rule: across a street (15 m gap) and diagonally across a junction (~21 m) both count
  expect(bs[0]!.neighbours).toEqual([1, 2, 3]);
  expect(bs[3]!.neighbours).toEqual([0, 1, 2]);
  expect(bs[1]!.neighbours).toEqual([0, 2, 3]);
  for (const b of bs) {
    expect(b.area).toBeCloseTo(85 * 85, -2);
    const m = /^(.+) y (.+)$/.exec(b.name);
    expect(m).not.toBeNull();
  }
  expect(new Set(bs.map((b) => b.name)).size).toBe(4);
});

test('blocks smaller than 600 m2 are dropped', () => {
  // 20 m grid: cells are 5 m squares after corridors; nothing survives
  expect(buildBlocks(gridMap(20)).length).toBe(0);
});

test('blockAt: street -> null, inside -> block id', () => {
  const bs = buildBlocks(gridMap());
  const idx = loadBlocks({ blocks: bs });
  expect(blockAt(idx, { x: 100, y: 50 })).toBeNull();
  expect(blockAt(idx, { x: 50, y: 50 })).toBe(0);
  expect(blockAt(idx, { x: 150, y: 150 })).toBe(3);
});

test('unnamed blocks fall back to Manzana <id>', () => {
  const m = gridMap();
  for (const e of m.roads.edges) delete e.name;
  expect(buildBlocks(m).map((b) => b.name)).toEqual(['Manzana 0', 'Manzana 1', 'Manzana 2', 'Manzana 3']);
});

/** Closed loop of named roads through the given corner points. */
function loopMap(loops: { pts: [number, number][]; names: string[] }[], bound: number): MapData {
  const nodes: MapData['roads']['nodes'] = [];
  const edges: MapData['roads']['edges'] = [];
  for (const l of loops) {
    const base = nodes.length;
    l.pts.forEach(([x, y], i) => nodes.push({ id: base + i, x, y }));
    l.pts.forEach((_, i) =>
      edges.push({ id: edges.length, a: base + i, b: base + ((i + 1) % l.pts.length), oneway: false, cls: 'residential', name: l.names[i]! }),
    );
  }
  return {
    version: 2, origin: { lat: 0, lon: 0 },
    bounds: { minX: 0, minY: 0, maxX: bound, maxY: bound },
    boundary: [{ x: 0, y: 0 }, { x: bound, y: 0 }, { x: bound, y: bound }, { x: 0, y: bound }],
    roads: { nodes, edges }, buildings: [], areas: [], lines: [], labels: [], pois: [], hotZone: { x: 0, y: 0, r: 1 },
  };
}

test('4 bordering streets: "<longest> entre <end A> y <end B>"', () => {
  // 300 x 100 block: Main (bottom) and Top are the long sides, X1 / X2 the ends
  const m = loopMap([{ pts: [[0, 0], [300, 0], [300, 100], [0, 100]], names: ['Main', 'X2', 'Top', 'X1'] }], 300);
  m.boundary = [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 100 }, { x: 0, y: 100 }];
  const bs = buildBlocks(m);
  expect(bs.length).toBe(1);
  expect(bs[0]!.name).toBe('Main entre X1 y X2');
});

test('2 bordering streets keep the "A y B" form', () => {
  const m = loopMap([{ pts: [[0, 0], [300, 0], [300, 100], [0, 100]], names: ['Main', 'Main', 'Top', 'Top'] }], 300);
  m.boundary = [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 100 }, { x: 0, y: 100 }];
  expect(buildBlocks(m)[0]!.name).toBe('Main y Top');
});

test('a large enclosed street loop becomes a hole; blockAt is null in it; area excludes it', () => {
  const m = loopMap(
    [
      { pts: [[0, 0], [400, 0], [400, 400], [0, 400]], names: ['O1', 'O2', 'O3', 'O4'] },
      { pts: [[150, 150], [250, 150], [250, 250], [150, 250]], names: ['I1', 'I2', 'I3', 'I4'] },
    ],
    400,
  );
  const bs = buildBlocks(m);
  expect(bs.length).toBe(2);
  const outer = bs.find((b) => b.holes.length === 1)!;
  expect(Math.abs(outer.area - (385 * 385 - 115 * 115))).toBeLessThan(200); // octagon corners trim a little
  const idx = loadBlocks({ blocks: bs });
  expect(blockAt(idx, { x: 150, y: 200 })).toBeNull(); // the loop's street
  expect(blockAt(idx, { x: 50, y: 50 })).toBe(outer.id);
  expect(pointInBlock(outer, outer.interiorPoint)).toBe(true);
});

test('real Martinez data', () => {
  const map = JSON.parse(readFileSync(new URL('../../../shared/data/martinez.json', import.meta.url), 'utf8')) as MapData;
  const file = JSON.parse(readFileSync(new URL('../../../shared/data/blocks.json', import.meta.url), 'utf8')) as {
    version: number;
    blocks: ReturnType<typeof buildBlocks>;
  };
  expect(file.version).toBe(1);
  const bs = file.blocks;
  expect(bs.length).toBeGreaterThanOrEqual(780);
  expect(bs.length).toBeLessThanOrEqual(860);
  expect(bs.filter((b) => b.neighbours.length === 0).length / bs.length).toBeLessThanOrEqual(0.02);
  expect(new Set(bs.map((b) => b.name)).size).toBe(bs.length);
  const idx = loadBlocks(file);
  const hz = map.hotZone;
  const near = [...bs].sort(
    (a, b) => Math.hypot(a.centroid.x - hz.x, a.centroid.y - hz.y) - Math.hypot(b.centroid.x - hz.x, b.centroid.y - hz.y),
  )[0]!;
  const v = near.poly[0]!;
  const p = { x: v.x + (near.centroid.x - v.x) * 0.05, y: v.y + (near.centroid.y - v.y) * 0.05 };
  expect(blockAt(idx, p)).toBe(near.id);

  // every block's interior point is really inside it
  for (const b of bs) expect(blockAt(idx, b.interiorPoint)).toBe(b.id);
  console.log('suffixed names on the real map:', bs.filter((b) => /\(\d+\)$/.test(b.name)).length);
});

test('blocks.json is reproducible from martinez.json', () => {
  const map = JSON.parse(readFileSync(new URL('../../../shared/data/martinez.json', import.meta.url), 'utf8')) as MapData;
  const committed = readFileSync(new URL('../../../shared/data/blocks.json', import.meta.url), 'utf8');
  expect(JSON.stringify({ version: 1, blocks: buildBlocks(map) })).toBe(committed);
}, 60_000);

/** Two blocks either side of two parallel vertical roads at x = 94 and x = 106 (a dual carriageway or a 27-32 m gap). */
function splitMap(cls: RoadClass, rail: boolean): MapData {
  const m = gridMap();
  m.boundary = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }];
  m.bounds = { minX: 0, minY: 0, maxX: 200, maxY: 100 };
  m.roads = {
    nodes: [{ id: 0, x: 94, y: -20 }, { id: 1, x: 94, y: 120 }, { id: 2, x: 106, y: -20 }, { id: 3, x: 106, y: 120 }],
    edges: [
      { id: 0, a: 0, b: 1, oneway: true, cls, name: 'Avenida' },
      { id: 1, a: 3, b: 2, oneway: true, cls, name: 'Avenida' },
    ],
  };
  m.lines = rail ? [{ kind: 'rail', pts: [{ x: 100, y: -20 }, { x: 100, y: 120 }] }] : [];
  return m;
}

test('blocks across a wide barrier (dual-carriageway avenue or rail line, gap <= 40 m) are neighbours; a plain wide gap is not', () => {
  const plain = buildBlocks(splitMap('residential', false));
  expect(plain).toHaveLength(2);
  expect(plain[0]!.neighbours).toEqual([]);
  const railed = buildBlocks(splitMap('residential', true));
  expect(railed[0]!.neighbours).toEqual([1]);
  expect(railed[1]!.neighbours).toEqual([0]);
  const avenue = buildBlocks(splitMap('secondary', false));
  expect(avenue[0]!.neighbours).toEqual([1]);
});

test('the real block graph is one connected component', () => {
  const file = JSON.parse(readFileSync(new URL('../../../shared/data/blocks.json', import.meta.url), 'utf8')) as {
    blocks: ReturnType<typeof buildBlocks>;
  };
  const bs = file.blocks;
  const byId = new Map(bs.map((b) => [b.id, b]));
  const seen = new Set([bs[0]!.id]);
  const q = [bs[0]!.id];
  while (q.length) for (const n of byId.get(q.pop()!)!.neighbours) if (!seen.has(n)) { seen.add(n); q.push(n); }
  expect(seen.size).toBe(bs.length);
  const mean = bs.reduce((s, b) => s + b.neighbours.length, 0) / bs.length;
  console.log('mean neighbours on the real map:', mean.toFixed(2));
  expect(mean).toBeLessThan(9);
});

// ---- anchors: standable curb points per block ---------------------------------------------------

const ANCHOR_R = WALKER_RADIUS + 0.2;

test('anchors: 1-6 per block, each a clear circle of WALKER_RADIUS + 0.2 in the block zone, spread around its curb', () => {
  const m = gridMap();
  const gm = loadGameMap(m);
  const bs = buildBlocks(m);
  const idx = loadBlocks({ blocks: bs });
  for (const b of bs) {
    expect(b.anchors.length).toBeGreaterThanOrEqual(1);
    expect(b.anchors.length).toBeLessThanOrEqual(6);
    for (const a of b.anchors) {
      expect(isFreeCircle(gm, a, ANCHOR_R)).toBe(true);
      expect(zoneAt(idx, a)).toBe(b.id);
      expect(blockAt(idx, a)).toBeNull(); // no buildings, off-road solid: the curb is the only standable ground
    }
    // spread: on an 85 m block the anchors span most of it on both axes
    const xs = b.anchors.map((a) => a.x);
    const ys = b.anchors.map((a) => a.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(40);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(40);
  }
});

test('real Martinez anchors: every block has 1-6, none solid, each standable and in its own zone', () => {
  const map = JSON.parse(readFileSync(new URL('../../../shared/data/martinez.json', import.meta.url), 'utf8')) as MapData;
  const file = JSON.parse(readFileSync(new URL('../../../shared/data/blocks.json', import.meta.url), 'utf8')) as {
    blocks: ReturnType<typeof buildBlocks>;
  };
  const gm = loadGameMap(map);
  const idx = loadBlocks(file);
  let total = 0;
  for (const b of file.blocks) {
    expect(b.anchors.length).toBeGreaterThanOrEqual(1);
    expect(b.anchors.length).toBeLessThanOrEqual(6);
    for (const a of b.anchors) {
      expect(isSolid(gm.collision, a)).toBe(false);
      expect(isFreeCircle(gm, a, ANCHOR_R)).toBe(true);
      expect(zoneAt(idx, a)).toBe(b.id);
    }
    total += b.anchors.length;
  }
  console.log(`anchors on the real map: ${total} over ${file.blocks.length} blocks, ${file.blocks.filter((b) => b.anchors.length < 6).length} blocks with < 6`);
}, 30_000);
