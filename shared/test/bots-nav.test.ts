import { expect, test } from 'vitest';
import { makeTestData, makeTestMap, nid } from './helpers';
import { findPath, carControl, walkMove, toInput } from '../src/sim/bots/nav';
import { loadGameMap } from '../src/gameMap';
import { stepCar, stepWalker } from '../src/physics';
import { buildCollision, isInsideBoundary, segmentHitsBuilding } from '../src/collision';
import { BOT_MAX_SPEED_FACTOR, CAR_MAX_SPEED } from '../src/constants';

const m = makeTestMap();
const g = m.graph;

test('path follows roads and respects one-way', () => {
  const p = findPath(g, { x: 100, y: 0 }, { x: 0, y: 0 });
  expect(p).not.toBeNull();
  // Direct edge (100,0)->(0,0) is one-way the other way: must detour, so >2 points.
  expect(p!.length).toBeGreaterThan(3);
  expect(p!.some((q) => q.x === 100 && q.y === 100)).toBe(true);
  expect(p![p!.length - 1]).toEqual({ x: 0, y: 0 });
});

test('unreachable under one-way falls back; off-graph still returns a path', () => {
  // Isolate node 0 reachability: from (0,0) everything reachable; make a graph where target only reachable backwards.
  const g2 = { ...g, adj: g.adj.map((a) => a.filter((e) => e.to !== nid(0))) };
  const p = findPath(g2, { x: 100, y: 0 }, { x: 0, y: 0 });
  expect(p).not.toBeNull();
  expect(p![p!.length - 1]).toEqual({ x: 0, y: 0 });
  const off = findPath(g, { x: 1, y: 1 }, { x: 1000, y: 1000 });
  expect(off).not.toBeNull();
  expect(off![off!.length - 1]).toEqual({ x: 1000, y: 1000 });
  const none = findPath({ ...g, xs: new Float64Array(0), ys: new Float64Array(0), ids: [], idToIndex: new Map(), adj: [] }, { x: 0, y: 0 }, { x: 1, y: 1 });
  expect(none).toBeNull();
});

test('car following a path reaches the goal within 60 s without leaving the boundary', () => {
  const path = findPath(g, { x: 0, y: 0 }, { x: 400, y: 400 })!;
  const b = { x: 0, y: 0, angle: 0, speed: 0 };
  let idx = 0;
  let reached = false;
  for (let i = 0; i < 60 * 30; i++) {
    const c = carControl(b, path, idx);
    idx = c.idx;
    stepCar(b, c, 1 / 30, m.collision);
    expect(isInsideBoundary(m.collision, b)).toBe(true);
    if (Math.hypot(b.x - 400, b.y - 400) < 15) {
      reached = true;
      break;
    }
  }
  expect(reached).toBe(true);
});

test('car speed never exceeds 0.85 x CAR_MAX_SPEED (plus one tick of accel)', () => {
  const path = findPath(g, { x: 0, y: 0 }, { x: 400, y: 0 })!;
  const b = { x: 0, y: 0, angle: 0, speed: 0 };
  let idx = 0;
  let max = 0;
  for (let i = 0; i < 40 * 30; i++) {
    const c = carControl(b, path, idx);
    idx = c.idx;
    stepCar(b, c, 1 / 30, m.collision);
    max = Math.max(max, b.speed);
  }
  expect(max).toBeGreaterThan(10);
  expect(max).toBeLessThanOrEqual(BOT_MAX_SPEED_FACTOR * CAR_MAX_SPEED + 8 / 30);
  expect(carControl({ x: 0, y: 0, angle: 0, speed: 0.9 * CAR_MAX_SPEED }, path, 0).throttle).toBe(0);
});

test('walker goes straight with line of sight and around the building without', () => {
  const clear = walkMove({ x: 0, y: 0 }, [{ x: 100, y: 0 }], 0, m.collision);
  expect(clear.move.x).toBeCloseTo(1);
  expect(clear.move.y).toBeCloseTo(0);
  const path = [{ x: 100, y: 100 }, { x: 100, y: 200 }, { x: 200, y: 200 }];
  const from = { x: 120, y: 150 };
  expect(segmentHitsBuilding(m.collision, from, path[2]!)).not.toBeNull();
  const r = walkMove(from, path, 0, m.collision);
  // heads toward first path point (left/up), not straight at the far target
  expect(r.move.x).toBeLessThan(0);
  const w = { x: 0, y: 0 };
  let idx = 0;
  const route = [{ x: 100, y: 100 }, { x: 100, y: 200 }, { x: 200, y: 200 }];
  for (let i = 0; i < 120 * 30; i++) {
    const r2 = walkMove(w, route, idx, m.collision);
    idx = r2.idx;
    stepWalker(w, r2.move, 1 / 30, m.collision);
  }
  expect(Math.hypot(w.x - 200, w.y - 200)).toBeLessThan(5);
});

test('toInput maps car and walker controls', () => {
  expect(toInput({ throttle: 1, steer: -0.5 }, 1.2)).toEqual({ up: true, down: false, left: true, right: false, fire: false, aim: 1.2, use: 0, start: 0, take: 0 });
  expect(toInput({ throttle: -0.3, steer: 0.1 }, 0)).toMatchObject({ up: false, down: true, left: false, right: false });
  expect(toInput({ move: { x: 1, y: -1 } }, 0)).toMatchObject({ right: true, up: true, left: false, down: false });
});

test('walker follows the road path across solid off-road space (no buildings)', () => {
  const d = makeTestData();
  d.buildings = [];
  d.roads.edges = [
    { id: 1, a: nid(0), b: nid(5), oneway: false, cls: 'residential' },
    { id: 2, a: nid(5), b: nid(6), oneway: false, cls: 'residential' },
    { id: 3, a: nid(6), b: nid(1), oneway: false, cls: 'residential' },
  ];
  d.areas = [];
  const ci = buildCollision(d, { offroadSolid: true });
  const g3 = loadGameMap(d, { offroadSolid: true }).graph;
  const path = findPath(g3, { x: 0, y: 0 }, { x: 100, y: 0 })!;
  const w = { x: 0, y: 0 };
  let idx = 0;
  for (let i = 0; i < 120 * 30; i++) {
    const r = walkMove(w, path, idx, ci);
    idx = r.idx;
    stepWalker(w, r.move, 1 / 30, ci);
  }
  expect(Math.hypot(w.x - 100, w.y)).toBeLessThan(3);
});

test('car brakes near the goal only on the final approach', () => {
  const loop = [{ x: 250, y: 0 }, { x: 300, y: 0 }, { x: 200, y: 0 }];
  const mid = carControl({ x: 195, y: 0, angle: 0, speed: 10 }, loop, 0);
  expect(mid.throttle).toBe(1);
  const end = carControl({ x: 195, y: 0, angle: 0, speed: 10 }, loop, 1);
  expect(end.throttle).toBe(-1);
});
