import { readFileSync } from 'node:fs';
import { test, expect } from 'vitest';
import { buildMap } from '../buildMap';
import type { OverpassJson } from '../buildMap';

const FIXTURE_REL = 1000;
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/overpass-mini.json', import.meta.url), 'utf8'),
) as OverpassJson;
const m = buildMap(fixture, { boundaryRelationId: FIXTURE_REL, stationName: 'Martínez', hotZoneRadius: 700 });

test('boundary is one stitched ring around the origin', () => {
  expect(m.boundary.length).toBe(4);
  expect(m.bounds.minX).toBeCloseTo(-200, 0);
  expect(m.bounds.maxY).toBeCloseTo(200, 0);
});

test('keeps only the largest road component', () => expect(m.roads.nodes.length).toBe(9));

test('oneway=-1 is reversed and marked oneway', () => {
  // OSM way 104 runs nodes 1 -> 4 -> 7; with oneway=-1 travel is 4 -> 1
  const e = m.roads.edges.find((e) => e.a === 4 && e.b === 1);
  expect(e).toBeDefined();
  expect(e!.oneway).toBe(true);
  expect(m.roads.edges.some((e) => e.a === 1 && e.b === 4)).toBe(false);
});

test('two-way roads are not oneway; tertiary class kept', () => {
  const e = m.roads.edges.find((e) => e.a === 2 && e.b === 5)!;
  expect(e.oneway).toBe(false);
  expect(m.roads.edges.some((e) => e.cls === 'tertiary')).toBe(true);
});

test('motorway is a line, not a road', () => {
  expect(m.lines.some((l) => l.kind === 'motorway')).toBe(true);
  expect(m.roads.edges.every((e) => e.cls !== ('motorway' as any))).toBe(true);
});

test('building outside boundary dropped', () => expect(m.buildings.length).toBe(2));

test('collinear building points are dropped', () => {
  expect(m.buildings.map((b) => b.pts.length).sort()).toEqual([4, 4]);
});

test('real buildings are v2 entries: building:levels kept, 2 when untagged', () => {
  expect(m.version).toBe(2);
  expect(m.buildings.every((b) => b.kind === 'real')).toBe(true);
  expect(m.buildings.map((b) => b.levels).sort()).toEqual([2, 3]);
});

test('park becomes a green area', () => expect(m.areas.map((a) => a.kind)).toEqual(['green']));

test('address POI named and snapped', () => {
  const p = m.pois.find((p) => p.name === 'Alvear 100')!;
  expect(p).toBeDefined();
  expect(m.roads.nodes.some((n) => n.id === p.node)).toBe(true);
});

test('POI far from roads dropped', () => expect(m.pois.find((p) => p.name === 'Café Test')).toBeUndefined());

test('hot zone at station', () => {
  expect(Math.hypot(m.hotZone.x, m.hotZone.y)).toBeLessThan(1);
  expect(m.hotZone.r).toBe(700);
});

test('throws when the station is missing', () => {
  expect(() => buildMap(fixture, { boundaryRelationId: FIXTURE_REL, stationName: 'Nowhere' as any, hotZoneRadius: 700 })).toThrow();
});

test('labels: Alvear labelled once, never upside down', () => {
  expect(m.labels.filter((l) => l.name === 'Alvear').length).toBe(1);
  m.labels.forEach((l) => expect(Math.abs(l.angle)).toBeLessThanOrEqual(Math.PI / 2));
});

test('coordinates are rounded to 0.1 m', () => {
  for (const n of m.roads.nodes) expect(Math.abs(n.x * 10 - Math.round(n.x * 10))).toBeLessThan(1e-6);
});
