import { expect, test } from 'vitest';
import type { Car, GameEvent, Package, Phase, PlayerInput, World } from '../src/types';
import { makeTestMap, makeTestWorld, idle } from './helpers';
import { addPlayer, createWorld, stepWorld } from '../src/sim/world';
import { damagePlayer } from '../src/sim/combat';
import { newBotState } from '../src/sim/bots/brain';
import { BOT_AIM_ERROR_DEG, BOT_FIRE_INTERVAL_S, BOT_MAX_SPEED_FACTOR, BOT_REACTION_S, BOT_RESPAWN_GRACE_S, BOT_THINK_S, CAR_ACCEL, CAR_MAX_SPEED } from '../src/constants';

const DT = 1 / 30;

const pkg = (): Package => ({ offerId: 'x', dropoff: { x: 0, y: 400, name: 'D' }, payout: 100, deadline: 1e9 });

function car(id: string, x: number, y: number, angle = 0): Car {
  return { id, x, y, angle, speed: 0, health: 100, driverId: null, ai: null, burning: false, burnT: 0 };
}

/** Test world with human `h` at (-40,-40) and bot `b` at (0,0), both past their spawn grace. */
function setup(phase: Phase = 'playing', w: World = makeTestWorld()) {
  w.phase = phase;
  w.phaseT = 900;
  const h = addPlayer(w, 'h', 'Human');
  const b = addPlayer(w, 'b', 'Bot');
  b.bot = true;
  h.x = -40; h.y = -40;
  b.x = 0; b.y = 0;
  h.spawnedAt = -100;
  b.spawnedAt = -100;
  w.bots.set('b', newBotState(b));
  return { w, h, b, s: () => w.bots.get('b')! };
}

/** Steps `secs` of sim; `each` runs after every tick with that tick's events; returning true stops. */
function run(w: World, secs: number, each?: (ev: GameEvent[]) => boolean | void, human?: (tick: number) => PlayerInput | null): void {
  const n = Math.round(secs / DT);
  for (let i = 0; i < n; i++) {
    const inputs = new Map<string, PlayerInput>();
    const hi = human?.(i);
    if (hi) inputs.set('h', hi);
    const ev = stepWorld(w, inputs, DT);
    if (each?.(ev)) return;
  }
}

const botShots = (ev: GameEvent[]) => ev.filter((e): e is Extract<GameEvent, { type: 'shot' }> => e.type === 'shot' && e.shooterId === 'b');

test('bot with an offer drives to the pickup and delivers within 120 s of sim time', () => {
  const { w } = setup();
  w.cars.set('c1', car('c1', 15, 0));
  let delivered = false;
  run(w, 120, (ev) => (delivered = ev.some((e) => e.type === 'delivered' && e.playerId === 'b')));
  expect(delivered).toBe(true);
});

test('bot grabs a dropped package within 150 m', () => {
  const { w } = setup();
  w.drops.set('d1', { id: 'd1', x: 100, y: 0, pkg: pkg() });
  let got = false;
  run(w, 60, (ev) => (got = ev.some((e) => e.type === 'pickedUp' && e.playerId === 'b' && e.stolen)));
  expect(got).toBe(true);
});

test('bot shoots a human carrier in line of sight; never through the building', () => {
  // Blocked: across the building corner, 21 m apart, both pinned in place.
  const a = setup();
  a.h.carrying = pkg();
  let shots = 0;
  run(a.w, 3, (ev) => {
    shots += botShots(ev).length;
    a.b.x = 125; a.b.y = 140;
    a.h.x = 140; a.h.y = 125;
  });
  expect(shots).toBe(0);
  expect(a.h.health).toBe(100);
  // Clear line of sight, 6 m apart: damage within 2 s.
  const c = setup();
  c.b.x = 100; c.b.y = 130;
  c.h.x = 100; c.h.y = 124;
  c.h.carrying = pkg();
  run(c.w, 2, () => c.h.health < 100);
  expect(c.h.health).toBeLessThan(100);
});

test('first shot comes after the reaction delay, later shots no faster than 0.7 s', () => {
  const { w, h, b, s } = setup();
  b.x = 100; b.y = 130;
  h.x = 100; h.y = 124;
  h.carrying = pkg();
  let tFight = -1;
  const times: number[] = [];
  run(w, 6, (ev) => {
    if (tFight < 0 && s().goal?.kind === 'fight') tFight = w.time;
    for (const _ of botShots(ev)) times.push(w.time);
    h.health = 100;
  });
  expect(tFight).toBeGreaterThan(0);
  expect(times.length).toBeGreaterThanOrEqual(5);
  expect(times[0]! - tFight).toBeGreaterThanOrEqual(BOT_REACTION_S - 1e-9);
  for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(BOT_FIRE_INTERVAL_S - 1e-6);
});

test('aim error stays within ±8°', () => {
  const { w, h, b, s } = setup();
  b.x = 100; b.y = 130;
  h.x = 100; h.y = 124;
  h.carrying = pkg();
  const errs: number[] = [];
  run(w, 60, (ev) => {
    for (const e of botShots(ev)) {
      const shot = Math.atan2(e.to.y - e.from.y, e.to.x - e.from.x);
      const exact = Math.atan2(h.y - e.from.y, h.x - e.from.x);
      errs.push(Math.abs(Math.atan2(Math.sin(shot - exact), Math.cos(shot - exact))));
    }
    h.health = 100;
    b.ammo = 24;
    s().targetT = 0; // keep the 15 s cap out of this test
    return errs.length >= 50;
  });
  expect(errs.length).toBe(50);
  const max = Math.max(...errs);
  expect(max).toBeLessThanOrEqual((BOT_AIM_ERROR_DEG * Math.PI) / 180 + 1e-6);
  expect(max).toBeGreaterThan((2 * Math.PI) / 180);
});

test('no shots at a human in the 3 s after their respawn', () => {
  const { w, h, b } = setup();
  b.x = 100; b.y = 130;
  damagePlayer(w, 'h', 1000, null, 'explosion');
  const shotTimes: number[] = [];
  run(w, 12, (ev) => {
    b.x = 100; b.y = 130;
    if (h.alive) {
      h.x = 100; h.y = 124;
      h.carrying = pkg();
      h.health = 100;
    }
    for (const _ of botShots(ev)) shotTimes.push(w.time);
  });
  expect(h.spawnedAt).toBeGreaterThan(4);
  expect(shotTimes.filter((t) => t < h.spawnedAt + BOT_RESPAWN_GRACE_S)).toEqual([]);
  expect(shotTimes.some((t) => t < h.spawnedAt + BOT_RESPAWN_GRACE_S + 2)).toBe(true);
});

test('bot stops targeting the same human after 15 s unless attacked', () => {
  const late = (attack: boolean): number => {
    const { w, h, b } = setup();
    b.x = 100; b.y = 130;
    h.x = 100; h.y = 124;
    h.carrying = pkg();
    let n = 0;
    run(
      w,
      22,
      (ev) => {
        if (w.time > 16) n += botShots(ev).length;
        h.health = 100;
        b.health = 100;
        h.ammo = 24;
        b.ammo = 24;
      },
      (i) => idle({ fire: attack && i > 0 && i % 60 === 0, aim: Math.atan2(b.y - h.y, b.x - h.x) }),
    );
    return n;
  };
  expect(late(false)).toBe(0);
  expect(late(true)).toBeGreaterThan(0);
});

test('jacked bot re-plans on foot', () => {
  const { w, h, b, s } = setup('lobby');
  const c = car('c1', 200, 100);
  c.driverId = 'b';
  b.carId = 'c1';
  b.x = 200; b.y = 100;
  w.cars.set('c1', c);
  run(w, 1, undefined, () => idle());
  const before = s().path;
  expect(before).not.toBeNull();
  // Human walks up beside the car and presses use.
  h.x = c.x; h.y = c.y + 2.5;
  run(w, 1 / 30, undefined, () => idle({ use: 1 }));
  expect(b.carId).toBeNull();
  expect(h.carId).toBe('c1');
  run(w, 1, undefined, () => idle({ use: 1 }));
  expect(s().goal).not.toBeNull();
  expect(s().path).not.toBeNull();
  expect(s().path).not.toBe(before);
  const at = { x: b.x, y: b.y };
  w.cars.set('c2', car('c2', b.x + 15, b.y));
  run(w, 15, undefined, () => idle({ use: 1 }));
  expect(b.carId === 'c2' || Math.hypot(b.x - at.x, b.y - at.y) > 20).toBe(true);
});

test('dead bot / lost package → new goal, no throw', () => {
  const { w, b, s } = setup();
  b.carrying = pkg();
  run(w, 1);
  expect(s().goal?.kind).toBe('deliver');
  damagePlayer(w, 'b', 1000, null, 'explosion');
  run(w, DT);
  expect(s().goal).toBeNull();
  run(w, 6.5);
  expect(b.alive).toBe(true);
  expect(s().goal).not.toBeNull();
  expect(s().goal?.kind).not.toBe('deliver');

  const two = setup();
  two.b.carrying = pkg();
  run(two.w, 1);
  expect(two.s().goal?.kind).toBe('deliver');
  two.b.carrying = null; // stolen / expired
  run(two.w, DT);
  expect(two.s().goal?.kind).not.toBe('deliver');
});

test('bots never press start; outside playing they only wander', () => {
  for (const phase of ['lobby', 'results'] as const) {
    const { w, s } = setup(phase);
    w.phaseT = 10; // results: past the start lock
    run(w, 10, () => {
      expect(w.inputs.get('b')?.start ?? 0).toBe(0);
      expect(s().goal?.kind).toBe('wander');
      expect(w.phase).toBe(phase);
    });
  }
});

test('stuck bot reverses then replans', () => {
  const { w, b, s } = setup('lobby');
  const c = car('c1', 127.9, 150, 0);
  c.driverId = 'b';
  b.carId = 'c1';
  b.x = c.x; b.y = c.y;
  w.cars.set('c1', c);
  const st = s();
  const straight = [{ x: 300, y: 150 }];
  st.goal = { kind: 'wander', to: { x: 300, y: 150 } };
  st.path = straight;
  st.idx = 0;
  st.replanT = 100;
  st.thinkT = 100;
  let reversed = false;
  run(w, 4, () => {
    if (st.reverseT > 0 && c.speed < -0.5) reversed = true;
    return reversed && st.reverseT <= 0 && st.path !== null && st.path !== straight;
  });
  expect(reversed).toBe(true);
  expect(st.path).not.toBe(straight);
  expect(st.path!.length).toBeGreaterThanOrEqual(2);
});

test('determinism: same seed and human inputs → identical bot positions after 60 s', () => {
  const once = () => {
    const { w, b } = setup('playing', createWorld(makeTestMap(), 7));
    const b2 = addPlayer(w, 'b2', 'Bot2');
    b2.bot = true;
    w.bots.set('b2', newBotState(b2));
    run(w, 60, undefined, (i) => idle({ start: i >= 1 ? 1 : 0, right: i % 200 < 100, up: i % 300 < 50 }));
    return { phase: w.phase, b: [b.x, b.y, b.cash], b2: [b2.x, b2.y, b2.cash] };
  };
  const r1 = once();
  expect(r1.phase).toBe('playing');
  expect(once()).toEqual(r1);
});

// ---- fix round 1 ----------------------------------------------------------------------------

test('fight-mode run-over never exceeds 0.85 x CAR_MAX_SPEED', () => {
  const { w, h, b, s } = setup();
  const c = car('c1', 0, 200, 0);
  c.driverId = 'b';
  b.carId = 'c1';
  b.x = c.x; b.y = c.y;
  w.cars.set('c1', c);
  h.carrying = pkg();
  h.x = 20; h.y = 200;
  let max = 0;
  let fought = false;
  run(w, 6, () => {
    h.x = c.x + 20; h.y = 200; // pedestrian target kept 20 m ahead
    h.health = 100;
    if (s().goal?.kind === 'fight') fought = true;
    max = Math.max(max, c.speed);
  });
  expect(fought).toBe(true);
  expect(max).toBeGreaterThan(10);
  expect(max).toBeLessThanOrEqual(BOT_MAX_SPEED_FACTOR * CAR_MAX_SPEED + CAR_ACCEL / 30 + 1e-9);
});

test('outside playing: no wheels, no use presses, wander target re-picked at most once per think', () => {
  const { w, b, s } = setup('lobby');
  w.cars.set('c1', car('c1', 20, 0));
  const picks: number[] = [];
  let last = '';
  run(w, 20, () => {
    const g = s().goal;
    expect(g?.kind).toBe('wander');
    const k = g && 'to' in g ? `${g.to.x},${g.to.y}` : '';
    if (k !== last) { picks.push(w.time); last = k; }
  });
  expect(s().use).toBe(0);
  expect(b.carId).toBeNull();
  for (let i = 1; i < picks.length; i++) expect(picks[i]! - picks[i - 1]!).toBeGreaterThanOrEqual(BOT_THINK_S - 1e-6);
});

test('a human car passing within range when the bot reaches its parked car: no press, no jack', () => {
  const { w, h, b, s } = setup();
  b.offer = { id: 'o', pickup: { x: 400, y: 400, name: 'P' }, dropoff: { x: 0, y: 400, name: 'D' }, payout: 100, timeLimit: 100, expiresAt: 1e9 };
  w.cars.set('c1', car('c1', 2.9, 0));
  const hc = car('hc', 300, 300, Math.PI / 2);
  hc.driverId = 'h';
  h.carId = 'hc';
  w.cars.set('hc', hc);
  run(w, DT, undefined, () => idle()); // first inputs adopted
  b.x = 0; b.y = 0;
  expect(s().goal).toEqual({ kind: 'wheels', carId: 'c1' });
  h.spawnedAt = w.time; // not a fight target
  hc.x = 0; hc.y = -3.2; hc.speed = 12;
  const use = s().use;
  run(w, DT, undefined, () => idle({ up: true }));
  expect(s().use).toBe(use);
  expect(h.carId).toBe('hc');
  expect(b.carId).not.toBe('hc');
});

test('stuck three times on the same goal → goal dropped for a new one', () => {
  const { w, b, s } = setup('lobby');
  const c = car('c1', 100, 100, Math.PI / 4);
  c.driverId = 'b';
  b.carId = 'c1';
  b.x = c.x; b.y = c.y;
  w.cars.set('c1', c);
  const st = s();
  st.goal = { kind: 'wander', to: { x: 150, y: 150 } }; // inside the building: unreachable
  st.thinkT = 100;
  let dropped = false;
  run(w, 40, () => {
    const g = st.goal;
    dropped = !!g && 'to' in g && (g.to.x !== 150 || g.to.y !== 150);
    return dropped;
  });
  expect(dropped).toBe(true);
});

// ---- obstacle braking and open-road run-over (fix round 2) ----

import { obstacleAhead, openRoad } from '../src/sim/bots/brain';
import { BOT_OBSTACLE_M, BOT_RUNOVER_CLEAR_M } from '../src/constants';

test('obstacleAhead sees a car or a walker in the 30 degree cone within reach, not beside or behind it', () => {
  const { w, h } = setup();
  const me = car('me', 0, 0, 0);
  w.cars.set('me', me);
  h.x = 500; h.y = 500;
  expect(obstacleAhead(w, me, 'b').any).toBe(false);
  w.cars.set('ahead', car('ahead', BOT_OBSTACLE_M - 1, 2, 0)); // ~14 degrees off the nose
  expect(obstacleAhead(w, me, 'b').any).toBe(true);
  w.cars.delete('ahead');
  w.cars.set('side', car('side', 3, 6, 0)); // ~63 degrees
  w.cars.set('behind', car('behind', -4, 0, 0));
  w.cars.set('far', car('far', BOT_OBSTACLE_M + 3, 0, 0));
  expect(obstacleAhead(w, me, 'b').any).toBe(false);
  h.x = 5; h.y = 0; // a person on foot dead ahead
  expect(obstacleAhead(w, me, 'b').any).toBe(true);
});

test('obstacleAhead reaches further when the car is fast (braking distance)', () => {
  const { w, h } = setup();
  h.x = 500; h.y = 500;
  const me = car('me', 0, 0, 0);
  w.cars.set('me', me);
  w.cars.set('o', car('o', BOT_OBSTACLE_M + 5, 0, 0));
  expect(obstacleAhead(w, me, 'b').any).toBe(false);
  me.speed = 18;
  expect(obstacleAhead(w, me, 'b').any).toBe(true);
});

test('a bot-driven car stops short of a parked car in its way instead of ramming it', () => {
  const { w, h, b, s } = setup();
  h.x = 500; h.y = 500;
  const mine = car('mine', 0, 0, 0);
  mine.driverId = 'b';
  mine.speed = 12;
  b.carId = 'mine';
  w.cars.set('mine', mine);
  const parked = car('parked', 30, 0, 0);
  w.cars.set('parked', parked);
  s().goal = { kind: 'wander', to: { x: 100, y: 0 } };
  s().thinkT = 100;
  run(w, 4);
  expect(parked.health).toBe(100);
  expect(mine.health).toBe(100);
});

test('openRoad: free line yes; another car near the line, or a wall on it, no', () => {
  const { w } = setup();
  const me = car('me', 0, 0, 0);
  w.cars.set('me', me);
  const target = { x: 40, y: 0 };
  expect(openRoad(w, me, target)).toBe(true);
  w.cars.set('near', car('near', 20, BOT_RUNOVER_CLEAR_M - 2, 0));
  expect(openRoad(w, me, target)).toBe(false);
  w.cars.delete('near');
  w.cars.set('wide', car('wide', 20, BOT_RUNOVER_CLEAR_M + 3, 0));
  expect(openRoad(w, me, target)).toBe(true);
  // A point outside the map boundary is solid: the line to it is not open road.
  expect(openRoad(w, me, { x: 1e6, y: 0 })).toBe(false);
});

// ---- fix round 3: swerve safety, human stall, crash bookkeeping ----

import { RUNOVER_MIN_SPEED, BOT_HUMAN_BLOCK_S, BOT_SWERVE_SPEED } from '../src/constants';

function botInCar(speed: number) {
  const ctx = setup();
  const { w, b, s } = ctx;
  const mine = car('mine', 0, 0, 0);
  mine.driverId = 'b';
  mine.speed = speed;
  b.carId = 'mine';
  w.cars.set('mine', mine);
  s().goal = { kind: 'wander', to: { x: 200, y: 0 } };
  s().thinkT = 100;
  return { ...ctx, mine };
}

test('a walker stepping into the cone mid-swerve makes the bot brake; the walker takes no damage', () => {
  const { w, h, s, mine } = botInCar(2);
  s().aroundT = 1.2;
  s().aroundSide = 1;
  h.x = 60; h.y = 0; // out of the cone for now
  let maxSpeed = 0;
  run(w, 1.5, () => {
    maxSpeed = Math.max(maxSpeed, mine.speed);
    if (w.time > 0.3) { h.x = mine.x + 7; h.y = mine.y; } // steps in front of the car
  });
  expect(h.health).toBe(100);
  expect(maxSpeed).toBeLessThan(RUNOVER_MIN_SPEED);
  expect(mine.speed).toBeLessThan(BOT_SWERVE_SPEED);
  expect(s().aroundT).toBe(0);
});

test('the swerve itself never accelerates past BOT_SWERVE_SPEED (below RUNOVER_MIN_SPEED)', () => {
  const { w, h, s, mine } = botInCar(0);
  h.x = 500; h.y = 500;
  s().aroundT = 1.2;
  let maxSpeed = 0;
  run(w, 1.2, () => { maxSpeed = Math.max(maxSpeed, mine.speed); });
  expect(maxSpeed).toBeLessThan(RUNOVER_MIN_SPEED);
  expect(BOT_SWERVE_SPEED).toBeLessThan(RUNOVER_MIN_SPEED);
});

test('a stopped human car in the way stalls the bot only BOT_HUMAN_BLOCK_S: it then goes elsewhere and never touches the car', () => {
  const { w, h, s, mine } = botInCar(0);
  const hc = car('hc', 8, 0, 0);
  hc.driverId = 'h';
  h.carId = 'hc';
  h.x = hc.x; h.y = hc.y;
  w.cars.set('hc', hc);
  let sawWander = false;
  run(w, BOT_HUMAN_BLOCK_S + 3, () => { if (s().goal?.kind === 'wander' && s().thinkT > 1) sawWander = true; }, () => idle());
  expect(hc.health).toBe(100);
  expect(hc.driverId).toBe('h');
  expect(mine.health).toBe(100);
  expect(sawWander).toBe(true);
});

test('health bookkeeping: a different car is not a crash', () => {
  const { w, s, mine } = botInCar(0);
  s().hpCarId = 'old';
  s().carHp = 100;
  mine.health = 40; // lower than the old car's, but another car
  s().goal = { kind: 'wander', to: { x: 200, y: 0 } };
  run(w, 0.1);
  expect(s().crashes).toBe(0);
  expect(s().hpCarId).toBe('mine');
});

test('obstacleAhead swerve side comes from the nearest car in the cone', () => {
  const { w, h } = setup();
  h.x = 500; h.y = 500;
  const me = car('me', 0, 0, 0);
  w.cars.set('me', me);
  w.cars.set('near', car('near', 6, -2, 0)); // left of heading (y < 0): swerve right (+1)
  w.cars.set('far', car('far', 12, 3, 0)); // right of heading, iterated last
  expect(obstacleAhead(w, me, 'b').side).toBe(1);
});

test('an away carrier (grace / stale input) is not targeted, shot or chased; a dropped package is still grabbed', () => {
  const a = setup();
  a.h.carrying = pkg();
  a.h.away = true;
  a.b.x = 100; a.b.y = 130;
  a.h.x = 100; a.h.y = 124;
  let shots = 0;
  run(a.w, 4, (ev) => { shots += botShots(ev).length; a.h.x = 100; a.h.y = 124; });
  expect(shots).toBe(0);
  expect(a.h.health).toBe(100);
  const g = a.s().goal;
  expect(g && 'targetId' in g).toBeFalsy();
  // the same scenario with a present carrier does get shot
  const c = setup();
  c.b.x = 100; c.b.y = 130; c.h.x = 100; c.h.y = 124; c.h.carrying = pkg();
  run(c.w, 2, () => c.h.health < 100);
  expect(c.h.health).toBeLessThan(100);
  // a package the away player dropped is still scavenged
  const d = setup();
  d.h.away = true;
  d.w.drops.set('d1', { id: 'd1', x: 100, y: 0, pkg: pkg() });
  let got = false;
  run(d.w, 60, (ev) => (got = ev.some((e) => e.type === 'pickedUp' && e.playerId === 'b' && e.stolen)));
  expect(got).toBe(true);
});
