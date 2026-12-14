import { test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { makeTestMap, makeTestData } from './helpers';
import { loadGameMap } from '../src/gameMap';
import type { MapData } from '../src/types';
import { resolveCircle, isInsideBoundary, segmentHitsBuilding, isInsideBuilding } from '../src/collision';

const m = makeTestMap();
test('circle inside building is pushed out', () => {
  const r = resolveCircle(m.collision, { x: 131, y: 150 }, 2);
  expect(r.hit).toBe(true);
  expect(r.x).toBeCloseTo(128, 1);
  expect(r.y).toBeCloseTo(150, 1);
});
test('circle in open street is untouched', () =>
  expect(resolveCircle(m.collision, { x: 50, y: 0 }, 2)).toMatchObject({ x: 50, y: 0, hit: false }));
test('boundary', () => {
  expect(isInsideBoundary(m.collision, { x: 0, y: 0 })).toBe(true);
  expect(isInsideBoundary(m.collision, { x: 500, y: 0 })).toBe(false);
});
test('segment hits building', () =>
  expect(segmentHitsBuilding(m.collision, { x: 100, y: 150 }, { x: 200, y: 150 })!.x).toBeCloseTo(130, 1));
test('segment missing building returns null', () =>
  expect(segmentHitsBuilding(m.collision, { x: 0, y: 0 }, { x: 100, y: 0 })).toBeNull());
test('isInsideBuilding', () => {
  expect(isInsideBuilding(m.collision, { x: 150, y: 150 })).toBe(true);
  expect(isInsideBuilding(m.collision, { x: 50, y: 50 })).toBe(false);
});

test('a generated house blocks a pistol ray (real v2 map)', () => {
  const data = JSON.parse(readFileSync(new URL('../data/martinez.json', import.meta.url), 'utf8')) as MapData;
  const map = loadGameMap(data);
  const house = data.buildings.find((b) => b.kind !== 'real')!;
  expect(house).toBeDefined();
  const xs = house.pts.map((p) => p.x);
  const ys = house.pts.map((p) => p.y);
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const a = { x: Math.min(...xs) - 20, y: cy };
  const b = { x: Math.max(...xs) + 20, y: cy };
  const hit = segmentHitsBuilding(map.collision, a, b);
  expect(hit).not.toBeNull();
  expect(hit!.x).toBeGreaterThan(a.x);
  expect(hit!.x).toBeLessThan(b.x);
});

test('loadGameMap rejects map version 1', () => {
  const v1 = { ...makeTestData(), version: 1 } as unknown as MapData;
  expect(() => loadGameMap(v1)).toThrow(/map version 1/);
});
