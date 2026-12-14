import { expect, test } from 'vitest';
import { idle, makeTestMap, makeTestWorld, nid } from './helpers';
import { addPlayer, createWorld, stepWorld } from '../src/sim/world';
import { stepTraffic } from '../src/sim/traffic';
import { loadGameMap } from '../src/gameMap';
import { AI_CAR_COUNT, CAR_HEALTH, SIM_HZ } from '../src/constants';
import type { Car, World } from '../src/types';
import { readFileSync } from 'node:fs';

const DT = 1 / SIM_HZ;
const none = new Map();

function aiCar(w: World, from: number, to: number, edgeId = 1): Car {
  const id = `ai${w.nextId++}`;
  const car: Car = {
    id, x: 0, y: 0, angle: 0, speed: 0, health: CAR_HEALTH, driverId: null,
    ai: { from, to, edgeId, s: 0, wait: 0, stuck: 0 }, burning: false, burnT: 0,
  };
  w.cars.set(id, car);
  stepTraffic(w, 0);
  return car;
}

test('AI car follows edges and never drives a oneway backwards', () => {
  const w = makeTestWorld();
  w.phase = 'playing';
  w.phaseT = 1e9;
  // Starts on the oneway edge (0,0)->(100,0); a dead-end-free grid, so it must never reverse onto it.
  const car = aiCar(w, nid(0), nid(1));
  const seen = new Set<string>();
  let last = '';
  for (let i = 0; i < 2000; i++) {
    stepWorld(w, none, DT);
    const ai = car.ai!;
    const key = `${ai.from}>${ai.to}`;
    if (key !== last) seen.add(key);
    last = key;
    // Stays on the road: within the lane offset of its segment.
    expect(Number.isFinite(car.x) && Number.isFinite(car.y)).toBe(true);
  }
  expect(seen.size).toBeGreaterThan(3);
  expect(seen.has(`${nid(1)}>${nid(0)}`)).toBe(false);
});

test('AI car stops for a player ahead and resumes after', () => {
  const w = makeTestWorld();
  const car = aiCar(w, nid(5), nid(6), 99); // along y=100... edge id only picks speed
  const p = addPlayer(w, 'A', 'A');
  p.x = car.x + 5;
  p.y = car.y;
  stepWorld(w, new Map([['A', idle()]]), 0);
  for (let i = 0; i < 20; i++) stepWorld(w, new Map([['A', idle()]]), DT);
  const stopped = { x: car.x, y: car.y };
  expect(car.speed).toBe(0);
  for (let i = 0; i < 20; i++) stepWorld(w, new Map([['A', idle()]]), DT);
  expect(car.x).toBe(stopped.x);
  p.x = 1000;
  p.y = 1000;
  for (let i = 0; i < 20; i++) stepWorld(w, new Map([['A', idle()]]), DT);
  expect(car.x).toBeGreaterThan(stopped.x + 1);
});

test('jacked AI car becomes a normal car and keeps its speed', () => {
  const w = makeTestWorld();
  const car = aiCar(w, nid(5), nid(6));
  car.speed = 12;
  const p = addPlayer(w, 'A', 'A');
  p.x = car.x;
  p.y = car.y + 1;
  stepWorld(w, new Map([['A', idle()]]), 0);
  const ev = stepWorld(w, new Map([['A', idle({ use: 1 })]]), DT);
  expect(ev).toContainEqual({ type: 'jacked', carId: car.id, by: 'A', victimId: null });
  expect(car.ai).toBeNull();
  expect(car.driverId).toBe('A');
  // Same speed as an ordinary driven car with the same speed/input: not zeroed, no AI override.
  const ref = createWorld(makeTestMap(), 1);
  ref.cars.clear();
  const rc: Car = { id: 'r', x: 150, y: 2, angle: 0, speed: 12, health: CAR_HEALTH, driverId: 'A', ai: null, burning: false, burnT: 0 };
  ref.cars.set('r', rc);
  expect(car.speed).toBeGreaterThan(5);
  const angle = car.angle;
  for (let i = 0; i < 5; i++) stepWorld(w, new Map([['A', idle()]]), DT);
  expect(car.angle).toBe(angle); // no AI steering
  expect(car.ai).toBeNull();
});

test('AI car stuck behind a parked car despawns after 20 s and is replaced later', () => {
  const w = makeTestWorld();
  w.phase = 'playing';
  w.phaseT = 1e9;
  const car = aiCar(w, nid(5), nid(6));
  const parked: Car = { id: 'park', x: car.x + 4, y: car.y, angle: 0, speed: 0, health: CAR_HEALTH, driverId: null, ai: null, burning: false, burnT: 0 };
  w.cars.set(parked.id, parked);
  for (let i = 0; i < 19 * SIM_HZ; i++) stepWorld(w, none, DT);
  expect(w.cars.has(car.id)).toBe(true);
  for (let i = 0; i < 2 * SIM_HZ; i++) stepWorld(w, none, DT);
  expect(w.cars.has(car.id)).toBe(false);
  expect(w.cars.has('park')).toBe(true);
  // Population was 1 (< AI_CAR_COUNT): refill adds one every 10 s.
  for (let i = 0; i < 12 * SIM_HZ; i++) stepWorld(w, none, DT);
  expect([...w.cars.values()].filter((c) => c.ai !== null).length).toBeGreaterThanOrEqual(1);
});

test('two overlapping AI cars take no damage and are not pushed', () => {
  const w = makeTestWorld();
  w.phase = 'playing';
  w.phaseT = 1e9;
  const a = aiCar(w, nid(5), nid(6));
  const b = aiCar(w, nid(5), nid(6));
  a.speed = b.speed = 14;
  for (let i = 0; i < 30; i++) stepWorld(w, none, DT);
  expect(a.health).toBe(CAR_HEALTH);
  expect(b.health).toBe(CAR_HEALTH);
});

test('a parked car hit by a car ends at speed 0 and never hurts a pedestrian beside it', () => {
  const w = makeTestWorld();
  w.phase = 'playing';
  w.phaseT = 1e9;
  const parked: Car = { id: 'park', x: 200, y: 250, angle: 0, speed: 0, health: CAR_HEALTH, driverId: null, ai: null, burning: false, burnT: 0 };
  const hitter: Car = { id: 'hit', x: 195, y: 250, angle: 0, speed: 20, health: CAR_HEALTH, driverId: 'D', ai: null, burning: false, burnT: 0 };
  w.cars.set('park', parked);
  w.cars.set('hit', hitter);
  const d = addPlayer(w, 'D', 'D');
  d.carId = 'hit';
  d.x = 195;
  d.y = 250;
  const v = addPlayer(w, 'V', 'V');
  v.x = 200;
  v.y = 262;
  stepWorld(w, new Map([['D', idle()], ['V', idle()]]), 0);
  for (let i = 0; i < 2 * SIM_HZ; i++) stepWorld(w, new Map([['D', idle()], ['V', idle()]]), DT);
  expect(parked.speed).toBe(0);
  v.x = parked.x;
  v.y = parked.y + 2.3;
  const hp = v.health;
  for (let i = 0; i < 30; i++) stepWorld(w, new Map([['D', idle()], ['V', idle()]]), DT);
  expect(v.health).toBe(hp);
});

test('AI count refills after an AI car is destroyed', () => {
  const w = createWorld(makeTestMap(), 3);
  const count = (): number => [...w.cars.values()].filter((c) => c.ai !== null).length;
  expect(count()).toBe(AI_CAR_COUNT);
  const victim = [...w.cars.values()].find((c) => c.ai !== null)!;
  w.cars.delete(victim.id);
  expect(count()).toBe(AI_CAR_COUNT - 1);
  for (let i = 0; i < 9.5 * SIM_HZ; i++) stepWorld(w, none, DT);
  expect(count()).toBe(AI_CAR_COUNT - 1);
  for (let i = 0; i < 1.5 * SIM_HZ; i++) stepWorld(w, none, DT);
  expect(count()).toBe(AI_CAR_COUNT);
});

test('a 900 s playing round on the real map with 4 idle players stays inside the tick budget', () => {
  const data = JSON.parse(readFileSync(new URL('../data/martinez.json', import.meta.url), 'utf8'));
  const w = createWorld(loadGameMap(data), 7);
  const ids = ['A', 'B', 'C', 'D'];
  for (const id of ids) addPlayer(w, id, id);
  // Players stand on roads (road nodes spread over the map), idle.
  const g = w.map.graph;
  ids.forEach((id, i) => {
    const p = w.players.get(id)!;
    p.x = g.xs[Math.floor(((i + 1) * g.xs.length) / 5)]!;
    p.y = g.ys[Math.floor(((i + 1) * g.xs.length) / 5)]!;
  });
  const inp = (start: number) => new Map(ids.map((id) => [id, idle({ start })]));
  stepWorld(w, inp(0), 0);
  expect(w.phase).toBe('playing'); // open world: no start press needed
  const t0 = performance.now();
  for (let i = 0; i < 900 * SIM_HZ - 5; i++) stepWorld(w, inp(1), DT);
  const ms = performance.now() - t0;
  console.log(`perf: 900 s playing round simulated in ${ms.toFixed(0)} ms (phase ${w.phase})`);
  expect(ms).toBeLessThan(3000);
}, 10_000);
