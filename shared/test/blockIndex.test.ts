import { test, expect } from 'vitest';
import { loadBlocks, blockAt, blockById, neighboursOf, zoneAt, anchorsOf } from '../src/turf/blockIndex';
import { ZONE_REACH_M } from '../src/constants';
import type { Block } from '../src/turf/blockIndex';

const sq = (x: number, y: number, s: number) => [
  { x, y },
  { x: x + s, y },
  { x: x + s, y: y + s },
  { x, y: y + s },
];
const blocks: Block[] = [
  { id: 0, poly: sq(0, 0, 100), centroid: { x: 50, y: 50 }, area: 10000, holes: [], interiorPoint: { x: 50, y: 50 }, anchors: [], name: 'A', neighbours: [1] },
  { id: 2, poly: sq(300, 0, 100), centroid: { x: 350, y: 50 }, area: 8000, holes: [sq(340, 40, 20)], interiorPoint: { x: 310, y: 10 }, anchors: [], name: 'C', neighbours: [] },
  { id: 1, poly: sq(120, 0, 100), centroid: { x: 170, y: 50 }, area: 10000, holes: [], interiorPoint: { x: 170, y: 50 }, anchors: [{ x: 115, y: 50 }], name: 'B', neighbours: [0] },
];
const idx = loadBlocks({ blocks });

test('blockAt returns the containing block id', () => {
  expect(blockAt(idx, { x: 10, y: 10 })).toBe(0);
  expect(blockAt(idx, { x: 150, y: 99 })).toBe(1);
});
test('blockAt is null on streets and outside', () => {
  expect(blockAt(idx, { x: 110, y: 50 })).toBeNull();
  expect(blockAt(idx, { x: -500, y: 900 })).toBeNull();
});
test('blockById and neighboursOf', () => {
  expect(blockById(idx, 1).name).toBe('B');
  expect(neighboursOf(idx, 0)).toEqual([1]);
  expect(() => blockById(idx, 9)).toThrow();
});

test('blockAt is null inside a hole, id around it', () => {
  expect(blockAt(idx, { x: 350, y: 50 })).toBeNull();
  expect(blockAt(idx, { x: 310, y: 10 })).toBe(2);
});

// ---- zones: a block plus its curb ---------------------------------------------------------------

test('zoneAt is blockAt inside a block', () => {
  expect(ZONE_REACH_M).toBe(12);
  expect(zoneAt(idx, { x: 10, y: 10 })).toBe(0);
  expect(zoneAt(idx, { x: 150, y: 99 })).toBe(1);
  expect(zoneAt(idx, { x: 310, y: 10 })).toBe(2);
});

test('zoneAt: on the street next to a block (within ZONE_REACH_M of its outer ring) is that block; nearest edge wins', () => {
  expect(zoneAt(idx, { x: 50, y: -11 })).toBe(0); // 11 m below block 0
  expect(zoneAt(idx, { x: 50, y: -13 })).toBeNull(); // 13 m: out of reach
  expect(zoneAt(idx, { x: -8, y: -8 })).toBe(0); // 11.3 m from the corner
  expect(zoneAt(idx, { x: -9, y: -9 })).toBeNull(); // 12.7 m
  expect(zoneAt(idx, { x: 105, y: 50 })).toBe(0); // 5 m from 0, 15 m from 1
  expect(zoneAt(idx, { x: 116, y: 50 })).toBe(1); // 16 m from 0, 4 m from 1
  expect(zoneAt(idx, { x: -500, y: 900 })).toBeNull();
});

test('zoneAt: an exact tie goes to the lower id, whatever the input order', () => {
  expect(zoneAt(idx, { x: 110, y: 50 })).toBe(0); // 10 m from both
  const rev = loadBlocks({ blocks: [...blocks].reverse() });
  expect(zoneAt(rev, { x: 110, y: 50 })).toBe(0);
});

test('zoneAt: a hole counts as the street of the block around it', () => {
  expect(blockAt(idx, { x: 350, y: 50 })).toBeNull();
  expect(zoneAt(idx, { x: 350, y: 50 })).toBe(2); // 10 m from the hole ring
});

test('anchorsOf: the block anchors, or its interior point when it has none', () => {
  expect(anchorsOf(blockById(idx, 1))).toEqual([{ x: 115, y: 50 }]);
  expect(anchorsOf(blockById(idx, 0))).toEqual([{ x: 50, y: 50 }]);
});
