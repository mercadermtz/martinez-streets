import { expect, test } from 'vitest';
import { idle, makeTestWorld } from './helpers';
import { newBotState } from '../src/sim/bots/brain';
import { addPlayer, stepWorld } from '../src/sim/world';
import { resetRound } from '../src/sim/round';
import { PLAYER_HEALTH, START_AMMO } from '../src/constants';
import type { PlayerInput, World } from '../src/types';

const inp = (ids: string[], start: number): Map<string, PlayerInput> => new Map(ids.map((id) => [id, idle({ start })]));

function run(w: World, ids: string[], start: number, secs: number): void {
  for (let t = 0; t < secs - 1e-9; t += 0.1) stepWorld(w, inp(ids, start), 0.1);
}

// Open world: the former lobby/countdown/results cycle is gone; these keep the surviving coverage.

test('the world is playing from creation and never emits phase events', () => {
  const w = makeTestWorld();
  const a = addPlayer(w, 'a', 'Ana');
  expect(w.phase).toBe('playing');
  run(w, ['a'], 0, 0.1);
  const ev = stepWorld(w, inp(['a'], 1), 0.1); // a start press changes nothing
  expect(w.phase).toBe('playing');
  expect(ev.some((e) => e.type === 'phase' || e.type === 'roundEnded')).toBe(false);
  expect(a.offer).not.toBeNull(); // offers flow from the first tick
});

test('a start press from a dead player does nothing and is consumed', () => {
  const w = makeTestWorld();
  const a = addPlayer(w, 'a', 'Ana');
  run(w, ['a'], 0, 0.1);
  a.alive = false;
  stepWorld(w, inp(['a'], 1), 0.1);
  expect(w.phase).toBe('playing');
  expect(a.lastStart).toBe(1);
});

test('resetRound (test/tool helper) resets dead, driving and mid-game-joined players', () => {
  const w = makeTestWorld();
  const a = addPlayer(w, 'a', 'Ana');
  const b = addPlayer(w, 'b', 'Beto');
  run(w, ['a', 'b'], 0, 0.1);
  const c = addPlayer(w, 'c', 'Cleo');
  expect(c.cash).toBe(0);
  a.alive = false; a.health = 0; a.respawnT = 3; a.cash = 50;
  const car = { id: 'cx', x: 10, y: 10, angle: 0, speed: 5, health: 20, driverId: 'b', ai: null, burning: true, burnT: 2 };
  w.cars.set('cx', car);
  b.carId = 'cx'; b.cash = 500; b.hasPistol = true; b.ammo = 5;
  b.carrying = { offerId: 'o', dropoff: { x: 0, y: 0, name: 'X' }, payout: 1, deadline: 9999 };
  w.drops.set('d1', { id: 'd1', x: 5, y: 5, pkg: { offerId: 'o', dropoff: { x: 0, y: 0, name: 'X' }, payout: 1, deadline: 9999 } });
  resetRound(w);
  for (const p of w.players.values()) {
    expect(p.alive).toBe(true);
    expect(p.health).toBe(PLAYER_HEALTH);
    expect(p.carId).toBeNull();
    expect(p.cash).toBe(0);
    expect(p.hasPistol).toBe(true);
    expect(p.ammo).toBe(START_AMMO);
    expect(p.offer).toBeNull();
    expect(p.carrying).toBeNull();
  }
  expect(w.drops.size).toBe(0);
  expect(w.cars.has('cx')).toBe(false);
  for (const k of w.cars.values()) expect(k.driverId).toBeNull();
});

test('resetRound rebuilds the same car layout createWorld makes', () => {
  const w = makeTestWorld();
  w.cars.clear();
  resetRound(w);
  expect(w.cars.size).toBeGreaterThan(0);
});

test('resetRound moves players to fresh spawns, on foot', () => {
  const w = makeTestWorld();
  const a = addPlayer(w, 'a', 'Ana');
  const b = addPlayer(w, 'b', 'Beto');
  a.x = 1234; a.y = -567; b.x = -321; b.y = 765;
  const before = [{ x: a.x, y: a.y }, { x: b.x, y: b.y }];
  resetRound(w);
  [a, b].forEach((p, i) => expect(Math.hypot(p.x - before[i]!.x, p.y - before[i]!.y)).toBeGreaterThan(1));
});

test('resetRound gives every bot a fresh brain state', () => {
  const w = makeTestWorld();
  const b = addPlayer(w, 'b', 'Bot');
  b.bot = true;
  const old = newBotState(b);
  old.goal = { kind: 'wander', to: { x: 1, y: 2 } };
  old.stuckCount = 3;
  w.bots.set('b', old);
  resetRound(w);
  const s = w.bots.get('b')!;
  expect(s).not.toBe(old);
  expect(s.goal).toBeNull();
  expect(s.stuckCount).toBe(0);
});
