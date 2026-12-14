import { test, expect } from 'vitest';
import { makeTestMap, nid } from './helpers';
import { nearestNode, outEdges, nodePos, randomNode } from '../src/roadGraph';
import { makeRng } from '../src/rng';
import { loadGameMap } from '../src/gameMap';
import type { MapData } from '../src/types';
import real from '../data/martinez.json';

const m = makeTestMap();
test('oneway respected', () => {
  const a = nearestNode(m.graph, { x: 0, y: 0 }), b = nearestNode(m.graph, { x: 100, y: 0 });
  expect(outEdges(m.graph, a).some((e) => e.to === b)).toBe(true);
  expect(outEdges(m.graph, b).some((e) => e.to === a)).toBe(false);
});
test('nodePos / randomNode filter', () => {
  expect(nodePos(m.graph, nearestNode(m.graph, { x: 200, y: 300 }))).toEqual({ x: 200, y: 300 });
  const rng = makeRng(3);
  for (let i = 0; i < 20; i++) expect(nodePos(m.graph, randomNode(m.graph, rng, (id) => id < nid(5))).y).toBe(0);
});
test('ids are OSM-style node ids', () => {
  const a = nearestNode(m.graph, { x: 0, y: 0 });
  expect(a).toBe(nid(0));
  expect(outEdges(m.graph, a).map((e) => e.to)).toContain(nid(1));
});
test('nodePos(poi.node) equals the POI position', () => {
  for (const poi of m.data.pois) expect(nodePos(m.graph, poi.node)).toEqual({ x: poi.x, y: poi.y });
});
test('unknown id throws', () => {
  expect(() => nodePos(m.graph, 3)).toThrow(/3/);
  expect(() => outEdges(m.graph, 3)).toThrow(/3/);
});
test('rng is deterministic', () => {
  expect(makeRng(1).next()).toBe(makeRng(1).next());
  const r = makeRng(7);
  for (let i = 0; i < 100; i++) { const v = r.next(); expect(v >= 0 && v < 1).toBe(true); }
  expect(makeRng(2).pick([5])).toBe(5);
});
test('real map loads fast and hot zone is near the graph', () => {
  const data = real as unknown as MapData;
  const t0 = performance.now();
  const g = loadGameMap(data);
  const ms = performance.now() - t0;
  expect(ms).toBeLessThan(2000);
  const n = nearestNode(g.graph, data.hotZone);
  const p = nodePos(g.graph, n);
  expect(Math.hypot(p.x - data.hotZone.x, p.y - data.hotZone.y)).toBeLessThan(100);
});
