import { expect, test } from 'vitest';
import { idle, makeTestWorld, nid } from './helpers';
import { stepTraffic } from '../src/sim/traffic';
import { addPlayer, removePlayer, stepWorld } from '../src/sim/world';
import { isInsideBuilding, isSolid } from '../src/collision';
import { CAR_HEALTH, CAR_MAX_SPEED, CAR_RADIUS, JACK_DAMAGE, MAX_DT, PLAYER_HEALTH, WALKER_RADIUS } from '../src/constants';
import type { Car, PlayerInput, World } from '../src/types';

function putCar(w: World, id: string, x: number, y: number, angle = 0): Car {
  const c: Car = { id, x, y, angle, speed: 0, health: CAR_HEALTH, driverId: null, ai: null, burning: false, burnT: 0 };
  w.cars.set(id, c);
  return c;
}

/** Adds a player at (x,y) and feeds it one input so its counters are adopted. */
function place(w: World, id: string, x: number, y: number): void {
  const p = addPlayer(w, id, id);
  p.x = x;
  p.y = y;
  stepWorld(w, new Map([[id, idle()]]), 0);
}

const tick = (w: World, inputs: Record<string, PlayerInput>, dt = 1 / 30) => stepWorld(w, new Map(Object.entries(inputs)), dt);

test('enter empty car within range, not beyond', () => {
  const w = makeTestWorld();
  const near = putCar(w, 'near', 200, 250);
  const far = putCar(w, 'far', 300, 250);
  place(w, 'A', 202.5, 250);
  place(w, 'B', 303.5, 250);
  const ev = tick(w, { A: idle({ use: 1 }), B: idle({ use: 1 }) });
  expect(w.players.get('A')!.carId).toBe('near');
  expect(near.driverId).toBe('A');
  expect(w.players.get('B')!.carId).toBeNull();
  expect(far.driverId).toBeNull();
  expect(ev).toContainEqual({ type: 'entered', carId: 'near', playerId: 'A' });
});

test('car-jack ejects player driver with damage', () => {
  const w = makeTestWorld();
  w.phase = 'playing'; // jack damage only applies while playing
  w.phaseT = 900;
  const car = putCar(w, 'c', 200, 250);
  place(w, 'B', 200, 250);
  tick(w, { B: idle({ use: 1 }) });
  expect(car.driverId).toBe('B');
  place(w, 'A', 202, 250);
  const ev = tick(w, { A: idle({ use: 1 }), B: idle({ use: 1 }) });
  const a = w.players.get('A')!;
  const b = w.players.get('B')!;
  expect(a.carId).toBe('c');
  expect(car.driverId).toBe('A');
  expect(b.carId).toBeNull();
  expect(b.health).toBe(PLAYER_HEALTH - JACK_DAMAGE);
  expect(ev).toContainEqual({ type: 'jacked', carId: 'c', by: 'A', victimId: 'B' });
  expect(isSolid(w.map.collision, b)).toBe(false);
});

test('jacking an AI car removes the AI driver', () => {
  const w = makeTestWorld();
  const car = putCar(w, 'c', 200, 250);
  car.ai = { from: nid(1), to: nid(2), edgeId: 2, s: 50, wait: 0, stuck: 0 }; // on the road at (150, 2)
  stepTraffic(w, 0);
  place(w, 'A', 151, 2);
  const ev = tick(w, { A: idle({ use: 1 }) });
  expect(car.ai).toBeNull();
  expect(car.driverId).toBe('A');
  expect(ev).toContainEqual({ type: 'jacked', carId: 'c', by: 'A', victimId: null });
});

test('two players jack the same car in one tick: first wins', () => {
  const w = makeTestWorld();
  const car = putCar(w, 'c', 200, 250);
  place(w, 'A', 201, 250);
  place(w, 'B', 199, 250);
  expect(() => tick(w, { A: idle({ use: 1 }), B: idle({ use: 1 }) })).not.toThrow();
  expect(car.driverId).toBe('A');
  expect(w.players.get('A')!.carId).toBe('c');
  expect(w.players.get('B')!.carId).toBeNull();
  expect(w.players.get('B')!.health).toBe(PLAYER_HEALTH);
});

test('exit next to a wall lands outside the building', () => {
  const w = makeTestWorld();
  // Facing south: the driver door (left, angle - pi/2) faces east, into the building at x=130.
  const car = putCar(w, 'c', 127, 150, Math.PI / 2);
  place(w, 'A', 127, 150);
  tick(w, { A: idle({ use: 1 }) });
  expect(car.driverId).toBe('A');
  const ev = tick(w, { A: idle({ use: 2 }) });
  const a = w.players.get('A')!;
  expect(a.carId).toBeNull();
  expect(car.driverId).toBeNull();
  expect(isInsideBuilding(w.map.collision, a)).toBe(false);
  for (let k = 0; k < 8; k++) {
    const t = (k / 8) * 2 * Math.PI;
    expect(isSolid(w.map.collision, { x: a.x + Math.cos(t) * WALKER_RADIUS, y: a.y + Math.sin(t) * WALKER_RADIUS })).toBe(false);
  }
  expect(ev).toContainEqual({ type: 'exited', carId: 'c', playerId: 'A' });
});

test('disconnect while driving leaves an empty stopped car', () => {
  const w = makeTestWorld();
  const car = putCar(w, 'c', 200, 250);
  place(w, 'A', 200, 250);
  tick(w, { A: idle({ use: 1 }) });
  for (let i = 0; i < 20; i++) tick(w, { A: idle({ use: 1, up: true }) });
  expect(car.speed).toBeGreaterThan(0);
  const x = car.x;
  removePlayer(w, 'A');
  expect(w.players.has('A')).toBe(false);
  expect(w.inputs.has('A')).toBe(false);
  expect(w.cars.get('c')).toBe(car);
  expect(car.driverId).toBeNull();
  expect(car.speed).toBe(0);
  tick(w, {});
  expect(car.x).toBe(x);
});

test('use counter is edge-triggered', () => {
  const w = makeTestWorld();
  const car = putCar(w, 'c', 200, 250);
  place(w, 'A', 201, 250);
  tick(w, { A: idle({ use: 1 }) });
  tick(w, { A: idle({ use: 1 }) });
  tick(w, { A: idle({ use: 1 }) });
  expect(car.driverId).toBe('A');
  expect(w.players.get('A')!.carId).toBe('c');
});

test('first input adopts counters without a phantom press', () => {
  const w = makeTestWorld();
  const car = putCar(w, 'c', 200, 250);
  const p = addPlayer(w, 'A', 'A');
  p.x = 201;
  p.y = 250;
  tick(w, { A: idle({ use: 57, start: 9 }) });
  expect(car.driverId).toBeNull();
  expect(p.lastUse).toBe(57);
  expect(p.lastStart).toBe(9);
  tick(w, { A: idle({ use: 58, start: 9 }) });
  expect(car.driverId).toBe('A');
});

test('missing and unknown inputs do not throw', () => {
  const w = makeTestWorld();
  const car = putCar(w, 'c', 200, 250);
  place(w, 'A', 200, 250);
  tick(w, { A: idle({ use: 1 }) });
  tick(w, { A: idle({ use: 1, up: true }) });
  expect(() => tick(w, { ghost: idle({ use: 5 }) })).not.toThrow();
  // Missing input = all-false with previous counters: no exit, car coasts down.
  expect(car.driverId).toBe('A');
  expect(w.players.has('ghost')).toBe(false);
  const fresh = addPlayer(w, 'B', 'B');
  expect(() => tick(w, {})).not.toThrow();
  expect(fresh.carId).toBeNull();
});

test('huge dt is clamped', () => {
  const w = makeTestWorld();
  const car = putCar(w, 'c', 200, 250);
  place(w, 'A', 200, 250);
  tick(w, { A: idle({ use: 1 }) });
  car.speed = CAR_MAX_SPEED;
  const x0 = car.x;
  tick(w, { A: idle({ use: 1, up: true }) }, 5);
  expect(car.x - x0).toBeLessThanOrEqual(CAR_MAX_SPEED * MAX_DT + 1e-6);
  expect(car.x - x0).toBeGreaterThan(0);
  const a = w.players.get('A')!;
  expect(a.x).toBe(car.x);
  expect(a.y).toBe(car.y);
});

test('on foot the player faces the aim angle and walks', () => {
  const w = makeTestWorld();
  place(w, 'A', 250, 250);
  tick(w, { A: idle({ right: true, aim: 1.25 }) });
  const a = w.players.get('A')!;
  expect(a.angle).toBe(1.25);
  expect(a.x).toBeGreaterThan(250);
});

test('a use press made while dead does not fire after respawn', () => {
  const w = makeTestWorld();
  const car = putCar(w, 'c', 200, 250);
  place(w, 'A', 201, 250);
  const a = w.players.get('A')!;
  a.alive = false;
  tick(w, { A: idle({ use: 1 }) });
  a.alive = true;
  tick(w, { A: idle({ use: 1 }) });
  expect(car.driverId).toBeNull();
  expect(a.carId).toBeNull();
});

test('contention loser does not fall back to another car in range', () => {
  const w = makeTestWorld();
  const car = putCar(w, 'c', 200, 250);
  const other = putCar(w, 'd', 197, 250); // in range of B, but farther than 'c'
  place(w, 'A', 201, 250);
  place(w, 'B', 199.5, 251);
  tick(w, { A: idle({ use: 1 }), B: idle({ use: 1 }) });
  expect(car.driverId).toBe('A');
  expect(other.driverId).toBeNull();
  expect(w.players.get('B')!.carId).toBeNull();
});

test('a jacked victim who also pressed use gets nothing that tick', () => {
  const w = makeTestWorld();
  const car = putCar(w, 'c', 200, 250);
  const other = putCar(w, 'd', 200, 247); // right where B lands (driver door, north)
  place(w, 'A', 202, 250); // A first in insertion order
  place(w, 'B', 200, 250);
  tick(w, { A: idle(), B: idle({ use: 1 }) });
  expect(car.driverId).toBe('B');
  tick(w, { A: idle({ use: 1 }), B: idle({ use: 2 }) });
  expect(car.driverId).toBe('A');
  expect(w.players.get('B')!.carId).toBeNull();
  expect(other.driverId).toBeNull();
});

test('non-finite dt is treated as 0', () => {
  const w = makeTestWorld();
  place(w, 'A', 250, 250);
  tick(w, { A: idle({ right: true }) }, Number.NaN);
  expect(w.time).toBe(0);
  expect(w.players.get('A')!.x).toBe(250);
});
