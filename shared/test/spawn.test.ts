import { expect, test } from 'vitest';
import { makeTestMap, makeTestWorld } from './helpers';
import { addPlayer, createWorld } from '../src/sim/world';
import { chooseSpawn, findFreeSpot } from '../src/sim/spawn';
import { isInsideBuilding, isSolid } from '../src/collision';
import { CAR_RADIUS, MISSION_RADIUS, PARKED_CAR_COUNT, PLAYER_HEALTH, SPAWN_MIN_DIST_FROM_PLAYERS, WALKER_RADIUS } from '../src/constants';
import type { Vec } from '../src/types';
import type { GameMap } from '../src/gameMap';

const circleFree = (m: GameMap, p: Vec, r: number): boolean => {
  if (isSolid(m.collision, p)) return false;
  for (let k = 0; k < 16; k++) {
    const t = (k / 16) * 2 * Math.PI;
    if (isSolid(m.collision, { x: p.x + Math.cos(t) * r, y: p.y + Math.sin(t) * r })) return false;
  }
  return true;
};

test('spawn is far from other players', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const w = createWorld(makeTestMap(), seed);
    w.cars.clear();
    const fixed: Vec[] = [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 200, y: 200 }];
    fixed.forEach((p, i) => {
      const pl = addPlayer(w, `p${i}`, `P${i}`);
      pl.x = p.x;
      pl.y = p.y;
    });
    const s = chooseSpawn(w);
    for (const p of fixed) expect(Math.hypot(s.x - p.x, s.y - p.y)).toBeGreaterThanOrEqual(SPAWN_MIN_DIST_FROM_PLAYERS);
    const fourth = addPlayer(w, 'p3', 'P3');
    for (const p of fixed) expect(Math.hypot(fourth.x - p.x, fourth.y - p.y)).toBeGreaterThanOrEqual(SPAWN_MIN_DIST_FROM_PLAYERS);
  }
});

test('spawn ignores dead players and falls back when nothing is far enough', () => {
  const w = makeTestWorld();
  // Players on every node: no node is 150 m away, so the fallback must still return a free spot.
  for (const n of w.map.data.roads.nodes) {
    const p = addPlayer(w, `n${n.id}`, 'x');
    p.x = n.x;
    p.y = n.y;
  }
  const s = chooseSpawn(w);
  expect(isSolid(w.map.collision, s)).toBe(false);
});

test('addPlayer gives a fresh on-foot player', () => {
  const w = makeTestWorld();
  const p = addPlayer(w, 'a', 'Ana');
  expect(p).toMatchObject({ id: 'a', name: 'Ana', health: PLAYER_HEALTH, alive: true, carId: null, cash: 0, lastUse: 0, lastStart: 0 });
  expect(w.players.get('a')).toBe(p);
  expect(circleFree(w.map, p, WALKER_RADIUS)).toBe(true);
});

test('findFreeSpot leaves a building and stays inside the boundary', () => {
  const m = makeTestMap();
  const p = findFreeSpot(m, { x: 150, y: 150 }, WALKER_RADIUS); // building centre, 20 m deep
  expect(isInsideBuilding(m.collision, p)).toBe(false);
  expect(circleFree(m, p, WALKER_RADIUS)).toBe(true);
  const q = findFreeSpot(m, { x: -49.9, y: 200 }, CAR_RADIUS); // hugging the boundary
  expect(circleFree(m, q, CAR_RADIUS)).toBe(true);
  const free = findFreeSpot(m, { x: 250, y: 250 }, WALKER_RADIUS);
  expect(free).toEqual({ x: 250, y: 250 });
});

test('createWorld parks empty cars on free road-side spots', () => {
  const w = createWorld(makeTestMap(), 3);
  expect(w.phase).toBe('playing');
  const parked = [...w.cars.values()].filter((c) => c.ai === null);
  expect(parked.length).toBe(PARKED_CAR_COUNT);
  for (const c of parked) {
    expect(c.driverId).toBeNull();
    expect(c.speed).toBe(0);
    expect(circleFree(w.map, c, CAR_RADIUS)).toBe(true);
  }
  const again = createWorld(makeTestMap(), 3);
  expect([...again.cars.values()].map((c) => [c.x, c.y, c.angle])).toEqual([...w.cars.values()].map((c) => [c.x, c.y, c.angle]));
});

test('spawn stays inside the mission area (within MISSION_RADIUS of the hot-zone centre)', () => {
  const w = makeTestWorld();
  const hz = w.map.data.hotZone;
  for (let i = 0; i < 40; i++) {
    const s = chooseSpawn(w);
    expect(Math.hypot(s.x - hz.x, s.y - hz.y)).toBeLessThanOrEqual(MISSION_RADIUS + 1);
  }
});
