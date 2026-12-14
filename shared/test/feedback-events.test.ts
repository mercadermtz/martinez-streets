import { expect, test } from 'vitest';
import { idle, makeTestWorld } from './helpers';
import { addPlayer, stepWorld } from '../src/sim/world';
import { damagePlayer, stepCombat } from '../src/sim/combat';
import { CAR_HEALTH, PISTOL_DAMAGE } from '../src/constants';
import type { Car, GameEvent, Player, PlayerInput, World } from '../src/types';

const DT = 1 / 30;
function playing(): World {
  const w = makeTestWorld();
  w.phase = 'playing';
  w.phaseT = 900;
  w.pickups.clear();
  return w;
}
function place(w: World, id: string, x: number, y: number): Player {
  const p = addPlayer(w, id, id);
  p.x = x;
  p.y = y;
  stepWorld(w, new Map([[id, idle()]]), 0);
  return p;
}
const tick = (w: World, inputs: Record<string, PlayerInput>): GameEvent[] => stepWorld(w, new Map(Object.entries(inputs)), DT);
function putCar(w: World, id: string, x: number, y: number, speed = 0, angle = 0): Car {
  const c: Car = { id, x, y, angle, speed, health: CAR_HEALTH, driverId: null, ai: null, burning: false, burnT: 0 };
  w.cars.set(id, c);
  return c;
}
const crashes = (ev: GameEvent[]) => ev.filter((e) => e.type === 'crash');

test('wall crash above threshold emits one crash event with speed', () => {
  const w = playing();
  const d = place(w, 'D', 150, 100);
  const c = putCar(w, 'c1', 150, 128.3, 20, Math.PI / 2);
  d.carId = 'c1';
  c.driverId = 'D';
  const ev = tick(w, { D: idle({ up: true }) });
  const cr = crashes(ev);
  expect(cr).toHaveLength(1);
  const e = cr[0]!;
  if (e.type !== 'crash') throw new Error('type');
  expect(e.carId).toBe('c1');
  expect(e.speed).toBeGreaterThan(5);
  expect(e.x).toBeCloseTo(c.x, 5);
  expect(e.y).toBeCloseTo(c.y, 5);
});

test('slow bump emits no crash', () => {
  const w = playing();
  const e = place(w, 'E', 150, 100);
  const c = putCar(w, 'c3', 150, 125, 3, Math.PI / 2);
  c.driverId = 'E';
  e.carId = 'c3';
  expect(crashes(tick(w, { E: idle() }))).toHaveLength(0);
});

test('car-car collision with damage emits crash', () => {
  const w = playing();
  const a = putCar(w, 'a', 300, 20, 10, 0);
  putCar(w, 'b', 303, 20, 0, 0);
  a.driverId = 'x';
  const ids = crashes(stepCombat(w, DT)).map((e) => (e.type === 'crash' ? e.carId : ''));
  expect(ids.length).toBeGreaterThan(0);
});

test('pistol hit emits hit with attacker and victim position', () => {
  const w = playing();
  const a = place(w, 'A', 220, 250);
  a.hasPistol = true;
  a.ammo = 12;
  const b = place(w, 'B', 260, 250);
  const ev = tick(w, { A: idle({ fire: true, aim: 0 }), B: idle() });
  expect(ev).toContainEqual({ type: 'hit', victimId: 'B', attackerId: 'A', x: b.x, y: b.y, cause: 'pistol' });
  expect(b.health).toBeLessThan(100);
  expect(PISTOL_DAMAGE).toBeGreaterThan(0);
});

test('damage to a dead player emits no hit', () => {
  const w = playing();
  const b = place(w, 'B', 260, 250);
  b.alive = false;
  expect(damagePlayer(w, 'B', 10, 'A', 'pistol')).toEqual([]);
});
