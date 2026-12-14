import { expect, test } from 'vitest';
import { idle, makeTestWorld } from './helpers';
import { addPlayer, createWorld, stepWorld } from '../src/sim/world';
import { resetRound } from '../src/sim/round';
import { damagePlayer, layoutPickups, stepCombat, stepRespawns } from '../src/sim/combat';
import { inMissionArea } from '../src/sim/missionArea';
import { isSolid } from '../src/collision';
import { makeTestMap } from './helpers';
import {
  BURN_SECONDS, CAR_CRASH_DAMAGE_PER_MPS, CAR_HEALTH, CRASH_MIN_SPEED, FIST_DAMAGE, JACK_DAMAGE, PICKUP_RESPAWN_SECONDS,
  PISTOL_AMMO_PER_PICKUP, PISTOL_DAMAGE, START_AMMO, PISTOL_HIT_RADIUS_WALKER, FIST_RANGE, PISTOL_PICKUP_COUNT, PLAYER_HEALTH, RESPAWN_SECONDS, RUNOVER_DAMAGE_PER_MPS,
} from '../src/constants';
import type { Car, GameEvent, Player, PlayerInput, World } from '../src/types';

const DT = 1 / 30;

function playing(): World {
  const w = makeTestWorld();
  w.phase = 'playing';
  w.phaseT = 900;
  w.pickups.clear();
  return w;
}
/** Adds a player at (x,y) and feeds one idle input so counters are adopted. */
function place(w: World, id: string, x: number, y: number): Player {
  const p = addPlayer(w, id, id);
  p.x = x;
  p.y = y;
  stepWorld(w, new Map([[id, idle()]]), 0);
  return p;
}
const tick = (w: World, inputs: Record<string, PlayerInput>, dt = DT): GameEvent[] => stepWorld(w, new Map(Object.entries(inputs)), dt);
function putCar(w: World, id: string, x: number, y: number, speed = 0, angle = 0): Car {
  const c: Car = { id, x, y, angle, speed, health: CAR_HEALTH, driverId: null, ai: null, burning: false, burnT: 0 };
  w.cars.set(id, c);
  return c;
}
function armed(p: Player, ammo = 12): void {
  p.hasPistol = true;
  p.ammo = ammo;
}

/** Players now start armed; fist tests need a bare-handed attacker. */
function unarmed(p: Player): void {
  p.hasPistol = false;
  p.ammo = 0;
}

test('pistol hits target in line of sight', () => {
  const w = playing();
  const a = place(w, 'A', 220, 250);
  armed(a);
  const b = place(w, 'B', 260, 250);
  const ev = tick(w, { A: idle({ fire: true, aim: 0 }), B: idle() });
  expect(b.health).toBe(PLAYER_HEALTH - PISTOL_DAMAGE);
  expect(a.ammo).toBe(11);
  expect(ev).toContainEqual({ type: 'shot', shooterId: 'A', from: { x: 220, y: 250 }, to: { x: 260 - PISTOL_HIT_RADIUS_WALKER, y: 250 } });
});

test('pistol blocked by building', () => {
  const w = playing();
  const a = place(w, 'A', 100, 150);
  armed(a);
  const b = place(w, 'B', 200, 150);
  const ev = tick(w, { A: idle({ fire: true, aim: 0 }), B: idle() });
  expect(b.health).toBe(PLAYER_HEALTH);
  const shot = ev.find((e) => e.type === 'shot');
  expect(shot && shot.type === 'shot' && shot.to.x).toBeCloseTo(130, 3);
  expect(a.ammo).toBe(11);
});

test('pistol is limited to its range', () => {
  const w = playing();
  const a = place(w, 'A', 0, 250);
  armed(a);
  const b = place(w, 'B', 60, 250);
  tick(w, { A: idle({ fire: true }), B: idle() });
  expect(b.health).toBe(PLAYER_HEALTH);
});

test('pistol cooldown limits rate', () => {
  const w = playing();
  const a = place(w, 'A', 220, 250);
  armed(a);
  place(w, 'B', 260, 250);
  let shots = 0;
  for (let i = 0; i < 30; i++) shots += tick(w, { A: idle({ fire: true }), B: idle() }).filter((e) => e.type === 'shot').length;
  expect(shots).toBe(3);
});

test('pistol hitting a car occupant damages the driver, not the car', () => {
  const w = playing();
  const a = place(w, 'A', 220, 250);
  armed(a);
  const b = place(w, 'B', 260, 250);
  const car = putCar(w, 'c', 260, 250);
  car.driverId = 'B';
  b.carId = 'c';
  tick(w, { A: idle({ fire: true }), B: idle() });
  expect(b.health).toBe(PLAYER_HEALTH - PISTOL_DAMAGE);
  expect(car.health).toBe(CAR_HEALTH);
});

test('no shooting from inside a car', () => {
  const w = playing();
  const a = place(w, 'A', 220, 250);
  armed(a);
  const b = place(w, 'B', 260, 250);
  const car = putCar(w, 'c', 220, 250);
  car.driverId = 'A';
  a.carId = 'c';
  const ev = tick(w, { A: idle({ fire: true }), B: idle() });
  expect(b.health).toBe(PLAYER_HEALTH);
  expect(a.ammo).toBe(12);
  expect(ev.some((e) => e.type === 'shot' || e.type === 'punch')).toBe(false);
});

test('out of ammo falls back to fists', () => {
  const w = playing();
  const a = place(w, 'A', 250, 250);
  armed(a, 0);
  const b = place(w, 'B', 250.8, 250);
  const ev = tick(w, { A: idle({ fire: true }), B: idle() });
  expect(b.health).toBe(PLAYER_HEALTH - FIST_DAMAGE);
  expect(ev).toContainEqual({ type: 'punch', attackerId: 'A', victimId: 'B' });
  expect(ev.some((e) => e.type === 'shot')).toBe(false);
});

test('punch only in front, within range', () => {
  const w = playing();
  unarmed(place(w, 'A', 250, 250));
  const behind = place(w, 'B', 249.2, 250);
  const far = place(w, 'C', 252.5, 250);
  const ev = tick(w, { A: idle({ fire: true, aim: 0 }), B: idle(), C: idle() });
  expect(behind.health).toBe(PLAYER_HEALTH);
  expect(far.health).toBe(PLAYER_HEALTH);
  expect(ev).toContainEqual({ type: 'punch', attackerId: 'A', victimId: null });
});

test('kill drops the carried package, clears the offer, ejects and schedules respawn', () => {
  const w = playing();
  const a = place(w, 'A', 250, 250);
  unarmed(a);
  a.carrying = { offerId: 'mine', dropoff: { x: 0, y: 0, name: 'Z' }, payout: 1, deadline: 1000 }; // so A cannot grab B's drop
  const b = place(w, 'B', 250.8, 250);
  b.carrying = { offerId: 'o', dropoff: { x: 400, y: 400, name: 'X' }, payout: 300, deadline: 1000 };
  b.offer = null;
  b.health = FIST_DAMAGE;
  const ev = tick(w, { A: idle({ fire: true }), B: idle() });
  expect(b.alive).toBe(false);
  expect(b.respawnT).toBeGreaterThan(RESPAWN_SECONDS - 0.1);
  expect(b.carrying).toBeNull();
  expect(w.drops.size).toBe(1);
  expect(ev).toContainEqual({ type: 'killed', victimId: 'B', killerId: 'A', cause: 'fist' });
  expect(ev.some((e) => e.type === 'dropped')).toBe(true);
});

test('death happens once and clears an existing offer', () => {
  const w = playing();
  const b = place(w, 'B', 250, 250);
  b.offer = { id: 'o', pickup: { x: 0, y: 0, name: 'A' }, dropoff: { x: 400, y: 0, name: 'B' }, payout: 1, timeLimit: 1, expiresAt: Infinity };
  const e1 = damagePlayer(w, 'B', 500, 'A', 'pistol');
  const e2 = damagePlayer(w, 'B', 500, 'A', 'pistol');
  expect(e1.filter((e) => e.type === 'killed')).toHaveLength(1);
  expect(e2).toEqual([]);
  expect(b.offer).toBeNull();
  expect(b.health).toBe(0);
});

test('dying driver is ejected, car stays and stops', () => {
  const w = playing();
  const b = place(w, 'B', 250, 250);
  const car = putCar(w, 'c', 250, 250, 10);
  car.driverId = 'B';
  b.carId = 'c';
  damagePlayer(w, 'B', 500, null, 'explosion');
  expect(b.carId).toBeNull();
  expect(car.driverId).toBeNull();
  expect(car.speed).toBe(0);
  expect(w.cars.has('c')).toBe(true);
});

test('jack that kills routes through the central death path', () => {
  const w = playing();
  const a = place(w, 'A', 253, 250);
  const b = place(w, 'B', 250, 250);
  const car = putCar(w, 'c', 250, 250);
  car.driverId = 'B';
  b.carId = 'c';
  b.health = JACK_DAMAGE;
  b.offer = { id: 'o', pickup: { x: 0, y: 0, name: 'A' }, dropoff: { x: 400, y: 0, name: 'B' }, payout: 1, timeLimit: 1, expiresAt: Infinity };
  const ev = tick(w, { A: idle({ use: 1 }), B: idle() });
  expect(a.carId).toBe('c');
  expect(b.alive).toBe(false);
  expect(b.respawnT).toBeGreaterThan(RESPAWN_SECONDS - 0.1);
  expect(b.offer).toBeNull();
  expect(ev).toContainEqual({ type: 'killed', victimId: 'B', killerId: 'A', cause: 'fist' });
});

test('run over at speed kills; slow nudge does not damage', () => {
  const w = playing();
  const w2 = playing();
  const d = place(w, 'D', 100, 250);
  const car = putCar(w, 'c', 100, 250, 10);
  car.driverId = 'D';
  d.carId = 'c';
  const v = place(w, 'V', 300, 350);
  v.x = 101.8;
  v.y = 250;
  v.health = 30;
  const ev = tick(w, { D: idle(), V: idle() });
  expect(v.health).toBeLessThanOrEqual(0);
  expect(v.alive).toBe(false);
  expect(ev).toContainEqual({ type: 'killed', victimId: 'V', killerId: 'D', cause: 'runover' });

  // damage scales with speed
  const d2 = place(w2, 'D', 100, 250);
  const car2 = putCar(w2, 'c', 100, 250, 6);
  car2.driverId = 'D';
  d2.carId = 'c';
  const v2 = place(w2, 'V', 300, 350);
  v2.x = 102.2;
  v2.y = 250;
  tick(w2, { D: idle(), V: idle() });
  expect(v2.health).toBeCloseTo(PLAYER_HEALTH - RUNOVER_DAMAGE_PER_MPS * 6, 0);
  expect(Math.hypot(v2.x - car2.x, v2.y - car2.y)).toBeGreaterThanOrEqual(2.3);

  // slow nudge: no damage but pushed out
  const w3 = playing();
  const d3 = place(w3, 'D', 100, 250);
  const car3 = putCar(w3, 'c', 100, 250, 2);
  car3.driverId = 'D';
  d3.carId = 'c';
  const v3 = place(w3, 'V', 300, 350);
  v3.x = 101.5;
  v3.y = 250;
  tick(w3, { D: idle(), V: idle() });
  expect(v3.health).toBe(PLAYER_HEALTH);
  expect(Math.hypot(v3.x - car3.x, v3.y - car3.y)).toBeGreaterThanOrEqual(2.4 - 1e-6);
});

test('run-over damages a given pair at most once per 0.5 s', () => {
  const w = playing();
  const car = putCar(w, 'c', 100, 250, 6);
  car.driverId = null;
  const v = place(w, 'V', 102.2, 250);
  stepCombat(w, DT);
  const h1 = v.health;
  expect(h1).toBeLessThan(PLAYER_HEALTH);
  // move the walker back into the car; still cooling down
  v.x = car.x + 1;
  v.y = car.y;
  w.time += 0.1;
  stepCombat(w, DT);
  expect(v.health).toBe(h1);
  v.x = car.x + 1;
  w.time += 0.5;
  stepCombat(w, DT);
  expect(v.health).toBeLessThan(h1);
});

test('hard crash damages the car; soft contact below CRASH_MIN_SPEED does not', () => {
  const w = playing();
  const c1 = putCar(w, 'c1', 100, 120, 20, Math.PI / 2); // heading south, wall (building top y=130) ahead
  const c2 = putCar(w, 'c2', 300, 20, 3, Math.PI / 2);
  c1.driverId = null;
  stepCombat(w, DT);
  // drive c1 via a player into the building
  const d = place(w, 'D', 150, 100);
  d.carId = 'c1';
  c1.driverId = 'D';
  c1.x = 150;
  c1.y = 128.3;
  c1.speed = 20;
  c1.angle = Math.PI / 2;
  tick(w, { D: idle({ up: true }) });
  expect(c1.health).toBeCloseTo(CAR_HEALTH - CAR_CRASH_DAMAGE_PER_MPS * 20, 0);
  expect(CRASH_MIN_SPEED).toBe(5);
  expect(c2.health).toBe(CAR_HEALTH);
  // gentle bump
  const w2 = playing();
  const e = place(w2, 'E', 150, 100);
  const c3 = putCar(w2, 'c3', 150, 125, 3, Math.PI / 2);
  c3.driverId = 'E';
  e.carId = 'c3';
  tick(w2, { E: idle() });
  expect(c3.health).toBe(CAR_HEALTH);
});

test('car-car collision pushes apart, exchanges half speeds and damages both', () => {
  const w = playing();
  const a = putCar(w, 'a', 300, 20, 10, 0);
  const b = putCar(w, 'b', 303, 20, 0, 0);
  a.driverId = 'x'; // undriven non-AI cars shed speed before the collision
  stepCombat(w, DT);
  expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(4 - 1e-6);
  expect(a.speed).toBeCloseTo(0, 5);
  expect(b.speed).toBeCloseTo(5, 5);
  expect(a.health).toBeCloseTo(CAR_HEALTH - CAR_CRASH_DAMAGE_PER_MPS * 10, 5);
  expect(b.health).toBeCloseTo(CAR_HEALTH - CAR_CRASH_DAMAGE_PER_MPS * 10, 5);
});

test('burning car ejects driver then explodes and damages nearby', () => {
  const w = playing();
  const d = place(w, 'D', 300, 20);
  const near = place(w, 'N', 350, 300);
  const far = place(w, 'F', 380, 380);
  const car = putCar(w, 'c', 300, 20, 8);
  car.driverId = 'D';
  d.carId = 'c';
  car.health = 5;
  const ev: GameEvent[] = [];
  // crash it: damage via the exported path
  ev.push(...stepCombat(w, 0)); // nothing
  const burn = w.cars.get('c')!;
  burn.health = 0;
  // reuse a hard hit through damageCar semantic: trigger by crashing into the building
  burn.health = 5;
  burn.x = 150;
  burn.y = 128.3;
  burn.angle = Math.PI / 2;
  burn.speed = 20;
  d.x = 150;
  d.y = 128.3;
  near.x = 151;
  near.y = 128;
  far.x = 200;
  far.y = 200;
  ev.push(...tick(w, { D: idle({ up: true }), N: idle(), F: idle() }));
  expect(burn.burning).toBe(true);
  expect(ev).toContainEqual({ type: 'carBurning', carId: 'c', x: burn.x, y: burn.y });
  expect(d.carId).toBeNull();
  expect(burn.driverId).toBeNull();
  expect(w.cars.has('c')).toBe(true);
  // cannot be re-entered while burning
  expect(ev).toContainEqual({ type: 'exited', carId: 'c', playerId: 'D' });
  const after: GameEvent[] = [];
  let press = 0;
  for (let t = 0; t < BURN_SECONDS + 0.5; t += DT) {
    near.x = burn.x + 1;
    near.y = burn.y;
    after.push(...tick(w, { D: idle(), N: idle({ use: ++press }), F: idle() }));
    expect(near.carId).toBeNull();
    if (w.cars.size === 0) break;
  }
  expect(after).toContainEqual({ type: 'carExploded', carId: 'c', x: burn.x, y: burn.y });
  expect(w.cars.has('c')).toBe(false);
  expect(near.health).toBe(PLAYER_HEALTH - 50);
  expect(far.health).toBe(PLAYER_HEALTH);
});

test('pickups: walking over one arms the player, then it respawns', () => {
  const w = playing();
  w.pickups.set('k1', { id: 'k1', x: 250, y: 250, availableAt: 0 });
  const p = place(w, 'A', 250, 250);
  tick(w, { A: idle() });
  expect(p.hasPistol).toBe(true);
  expect(p.ammo).toBe(START_AMMO + PISTOL_AMMO_PER_PICKUP);
  expect(w.pickups.get('k1')!.availableAt).toBeGreaterThan(w.time + PICKUP_RESPAWN_SECONDS - 1);
  tick(w, { A: idle() });
  expect(p.ammo).toBe(START_AMMO + PISTOL_AMMO_PER_PICKUP); // not available yet
});

test('layoutPickups places the configured count, all inside the mission area', () => {
  const w = createWorld(makeTestMap(), 5);
  expect(w.pickups.size).toBe(PISTOL_PICKUP_COUNT);
  expect([...w.pickups.values()].every((k) => inMissionArea(w, k))).toBe(true);
  layoutPickups(w);
  expect(w.pickups.size).toBe(PISTOL_PICKUP_COUNT);
  resetRound(w);
  expect(w.pickups.size).toBe(PISTOL_PICKUP_COUNT);
});

test('respawn keeps cash, restores the starting pistol, spawns away from others', () => {
  const w = playing();
  const a = place(w, 'A', 0, 0);
  const b = place(w, 'B', 400, 400);
  armed(b);
  b.cash = 777;
  damagePlayer(w, 'B', 500, 'A', 'pistol');
  expect(b.alive).toBe(false);
  for (let t = 0; t < RESPAWN_SECONDS - 0.2; t += DT) stepRespawns(w, DT);
  expect(b.alive).toBe(false);
  expect(b.respawnT).toBeGreaterThan(0);
  stepRespawns(w, 0.5);
  expect(b.alive).toBe(true);
  expect(b.health).toBe(PLAYER_HEALTH);
  expect(b.hasPistol).toBe(true);
  expect(b.ammo).toBe(START_AMMO);
  expect(b.cash).toBe(777);
  expect(b.respawnT).toBe(0);
  expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeGreaterThanOrEqual(150);
  expect(isSolid(w.map.collision, b)).toBe(false);
});

test('a respawned player gets a fresh offer on the next delivery tick', () => {
  const w = playing();
  const b = place(w, 'B', 400, 400);
  damagePlayer(w, 'B', 500, null, 'explosion');
  stepRespawns(w, RESPAWN_SECONDS + 0.1);
  expect(b.offer).toBeNull();
  tick(w, { B: idle() });
  expect(b.offer).not.toBeNull();
});

test('no damage outside playing phase', () => {
  for (const phase of ['lobby', 'countdown', 'results'] as const) {
    const w = playing();
    w.phase = phase;
    const a = place(w, 'A', 220, 250);
    armed(a);
    const b = place(w, 'B', 221, 250);
    const car = putCar(w, 'c', 300, 20, 10);
    place(w, 'V', 302, 20);
    const jacker = place(w, 'J', 400, 400);
    const driver = place(w, 'K', 398, 400);
    const jcar = putCar(w, 'jc', 398, 400);
    jcar.driverId = 'K';
    driver.carId = 'jc';
    driver.health = JACK_DAMAGE;
    const ev = tick(w, { A: idle({ fire: true }), B: idle(), V: idle(), J: idle({ use: 1 }), K: idle() });
    expect(jacker.carId).toBe('jc'); // the jack itself still happens
    expect(driver.health).toBe(JACK_DAMAGE);
    expect(driver.alive).toBe(true);
    expect(ev.some((e) => e.type === 'killed')).toBe(false);
    expect(b.health).toBe(PLAYER_HEALTH);
    expect(w.players.get('V')!.health).toBe(PLAYER_HEALTH);
    expect(a.ammo).toBe(12);
    expect(car.health).toBe(CAR_HEALTH);
  }
});

test('pistol rays use the larger on-foot hit radius; fists reach FIST_RANGE', () => {
  expect(PISTOL_HIT_RADIUS_WALKER).toBe(1.0);
  expect(FIST_RANGE).toBe(1.8);
  const w = playing();
  const a = place(w, 'A', 220, 250);
  armed(a);
  const b = place(w, 'B', 240, 250.9); // 0.9 m off the ray: a miss with the 0.4 m body radius
  tick(w, { A: idle({ fire: true, aim: 0 }), B: idle() });
  expect(b.health).toBe(PLAYER_HEALTH - PISTOL_DAMAGE);
  const w2 = playing();
  unarmed(place(w2, 'A', 250, 250));
  const c = place(w2, 'C', 251.7, 250);
  tick(w2, { A: idle({ fire: true, aim: 0 }), C: idle() });
  expect(c.health).toBe(PLAYER_HEALTH - FIST_DAMAGE);
});
