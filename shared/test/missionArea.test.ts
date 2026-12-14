import { expect, test } from 'vitest';
import { idle, makeTestData } from './helpers';
import { loadGameMap } from '../src/gameMap';
import { addPlayer, createWorld, stepWorld } from '../src/sim/world';
import { resetRound } from '../src/sim/round';
import { damagePlayer, layoutPickups, stepRespawns } from '../src/sim/combat';
import { deliveryPlaces, makeOffer } from '../src/sim/deliveries';
import { chooseSpawn } from '../src/sim/spawn';
import { inMissionArea, missionCentre } from '../src/sim/missionArea';
import {
  AI_CENTRE_RADIUS, DELIVERY_MAX_DIST, DELIVERY_MIN_DIST, MISSION_RADIUS, PISTOL_AMMO_PER_PICKUP, RESPAWN_SECONDS, START_AMMO,
} from '../src/constants';
import type { MapData, World } from '../src/types';
import real from '../data/martinez.json';

/** Test map with the hot zone moved to the corner so only part of it lies in the mission area. */
function cornerWorld(): World {
  const data = makeTestData();
  data.hotZone = { x: 0, y: 0, r: 150 };
  const w = createWorld(loadGameMap(data, { offroadSolid: false }), 1);
  w.cars.clear();
  return w;
}

test('spawn and respawn give pistol + 24', () => {
  const w = cornerWorld();
  const p = addPlayer(w, 'A', 'A');
  expect(p.hasPistol).toBe(true);
  expect(p.ammo).toBe(START_AMMO);
  w.phase = 'playing';
  p.ammo = 3;
  damagePlayer(w, 'A', 500, null, 'pistol');
  for (let t = 0; t < RESPAWN_SECONDS + 1; t += 0.1) stepRespawns(w, 0.1);
  expect(p.alive).toBe(true);
  expect(p.hasPistol).toBe(true);
  expect(p.ammo).toBe(START_AMMO);
  p.hasPistol = false;
  p.ammo = 0;
  resetRound(w);
  expect(p.hasPistol).toBe(true);
  expect(p.ammo).toBe(START_AMMO);
});

test('pickup with ammo adds 12 on top of 24', () => {
  const w = cornerWorld();
  w.phase = 'playing';
  w.phaseT = 900;
  w.pickups.clear();
  const p = addPlayer(w, 'A', 'A');
  p.x = 50;
  p.y = 50;
  w.pickups.set('k1', { id: 'k1', x: 50, y: 50, availableAt: 0 });
  stepWorld(w, new Map([['A', idle()]]), 0.03);
  expect(p.ammo).toBe(START_AMMO + PISTOL_AMMO_PER_PICKUP);
  expect(p.ammo).toBe(36);
});

test('offers stay inside the mission area, 150-500 m', () => {
  const w = cornerWorld();
  for (let i = 0; i < 500; i++) {
    const o = makeOffer(w);
    expect(inMissionArea(w, o.pickup)).toBe(true);
    expect(inMissionArea(w, o.dropoff)).toBe(true);
    const d = Math.hypot(o.pickup.x - o.dropoff.x, o.pickup.y - o.dropoff.y);
    expect(d).toBeGreaterThanOrEqual(DELIVERY_MIN_DIST);
    expect(d).toBeLessThanOrEqual(DELIVERY_MAX_DIST);
  }
});

test('spawns are inside the mission area when possible', () => {
  const w = cornerWorld();
  for (let i = 0; i < 100; i++) {
    const s = chooseSpawn(w);
    expect(Math.hypot(s.x, s.y)).toBeLessThanOrEqual(MISSION_RADIUS + 31); // free-spot snap moves <= 30 m
  }
  const c = missionCentre(w);
  expect(c).toEqual({ x: 0, y: 0 });
});

test('pistol pickups are inside the mission area', () => {
  const w = cornerWorld();
  for (let i = 0; i < 10; i++) {
    layoutPickups(w);
    expect([...w.pickups.values()].every((k) => inMissionArea(w, k))).toBe(true);
  }
});

test('~70% of AI cars spawn within 800 m of the centre (real map)', () => {
  const map = loadGameMap(real as unknown as MapData);
  let near = 0;
  let total = 0;
  for (let seed = 1; seed <= 5; seed++) {
    const w = createWorld(map, seed);
    const c = missionCentre(w);
    for (const car of w.cars.values()) {
      if (car.ai === null) continue;
      total++;
      if (Math.hypot(car.x - c.x, car.y - c.y) <= AI_CENTRE_RADIUS + 20) near++;
    }
  }
  expect(total).toBeGreaterThan(100);
  expect(near / total).toBeGreaterThanOrEqual(0.6);
  expect(near / total).toBeLessThanOrEqual(0.85);
});

test('real map has at least 60 delivery places inside the mission area', () => {
  const map = loadGameMap(real as unknown as MapData);
  const w = createWorld(map, 1);
  const n = deliveryPlaces(map).filter((p) => inMissionArea(w, p)).length;
  expect(n).toBeGreaterThanOrEqual(60);
});
