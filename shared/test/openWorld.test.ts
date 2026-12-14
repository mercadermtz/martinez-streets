import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { idle, makeTestWorld } from './helpers';
import { loadGameMap } from '../src/gameMap';
import { addPlayer, createWorld, stepWorld } from '../src/sim/world';
import { chooseSpawn } from '../src/sim/spawn';
import { makeOffer, deliveryPlaces } from '../src/sim/deliveries';
import { newBotState } from '../src/sim/bots/brain';
import { blockAt, loadBlocks, zoneAt, type Block } from '../src/turf/blockIndex';
import { MISSION_RADIUS } from '../src/constants';
import type { TurfView, World } from '../src/types';

const sq = (x: number, y: number, h: number) => [
  { x: x - h, y: y - h }, { x: x + h, y: y - h }, { x: x + h, y: y + h }, { x: x - h, y: y + h },
];
const block = (id: number, x: number, y: number, h: number): Block => ({
  id, poly: sq(x, y, h), holes: [], centroid: { x, y }, interiorPoint: { x, y }, anchors: [{ x, y }], area: 4 * h * h, name: `B${id}`, neighbours: [],
});

/** Test-world turf: block 1 around (0,0), block 2 around (200,200), block 3 around (400,400). */
function withTurf(w: World): TurfView {
  const blocks = loadBlocks({ blocks: [block(1, 0, 0, 60), block(2, 200, 200, 60), block(3, 400, 400, 60)] });
  w.turf = { blocks, owner: new Map(), underAttack: new Set(), crewOf: new Map(), gangOf: new Map(), attackable: () => false, defenderCount: () => 0 };
  return w.turf;
}

test('the world never leaves playing across 2 h of steps', () => {
  const w = makeTestWorld();
  addPlayer(w, 'a', 'Ana');
  for (let i = 0; i < 2 * 3600 * 10; i++) {
    stepWorld(w, new Map([['a', idle({ start: i % 50 === 0 ? i + 1 : 0 })]]), 0.1); // start presses are ignored
    if (w.phase !== 'playing') throw new Error(`phase ${w.phase} at step ${i}`);
  }
  expect(w.phase).toBe('playing');
});

test('offers are centred on the player: both ends within MISSION_RADIUS, 150-500 m apart', () => {
  const data = JSON.parse(readFileSync(new URL('../data/martinez.json', import.meta.url), 'utf8'));
  const w = createWorld(loadGameMap(data), 5);
  // Anchors with company (an isolated place falls back to the old rule): extreme west/east among places with >= 3 others nearby.
  const all = deliveryPlaces(w.map);
  const pl = all.filter((p) => all.filter((q) => Math.hypot(p.x - q.x, p.y - q.y) <= MISSION_RADIUS).length >= 4);
  const west = pl.reduce((a, b) => (b.x < a.x ? b : a));
  const east = pl.reduce((a, b) => (b.x > a.x ? b : a));
  expect(Math.hypot(west.x - east.x, west.y - east.y)).toBeGreaterThan(2 * MISSION_RADIUS);
  for (const at of [west, east]) {
    for (let i = 0; i < 25; i++) {
      const o = makeOffer(w, at);
      for (const e of [o.pickup, o.dropoff]) expect(Math.hypot(e.x - at.x, e.y - at.y)).toBeLessThanOrEqual(MISSION_RADIUS);
      const d = Math.hypot(o.pickup.x - o.dropoff.x, o.pickup.y - o.dropoff.y);
      expect(d).toBeGreaterThanOrEqual(150);
      expect(d).toBeLessThanOrEqual(500);
    }
  }
  // stepDeliveries uses the player's own position.
  const a = addPlayer(w, 'a', 'Ana');
  a.x = east.x; a.y = east.y;
  stepWorld(w, new Map(), 0.1);
  expect(Math.hypot(a.offer!.pickup.x - east.x, a.offer!.pickup.y - east.y)).toBeLessThanOrEqual(MISSION_RADIUS);
});

test('spawn lands in an own-crew block, never an under-attack one', () => {
  const w = makeTestWorld();
  const t = withTurf(w);
  addPlayer(w, 'a', 'Ana');
  t.crewOf.set('a', 'crewA');
  t.owner.set(1, 'crewA');
  t.owner.set(2, 'crewA');
  t.owner.set(3, 'crewB');
  t.underAttack.add(1);
  for (let i = 0; i < 30; i++) expect(zoneAt(t.blocks, chooseSpawn(w, 'a'))).toBe(2);
  t.underAttack.clear();
  const seen = new Set<number | null>();
  for (let i = 0; i < 60; i++) seen.add(zoneAt(t.blocks, chooseSpawn(w, 'a')));
  expect([...seen].sort()).toEqual([1, 2]);
});

test('crew spawns are a random anchor of a random own block (curb points, outside the polygon)', () => {
  const w = makeTestWorld();
  const t = withTurf(w);
  addPlayer(w, 'a', 'Ana');
  t.crewOf.set('a', 'crewA');
  t.owner.set(2, 'crewA');
  const anchors = [{ x: 200, y: 135 }, { x: 200, y: 265 }]; // road x=200, 5 m outside block 2
  t.blocks.byId.get(2)!.anchors = anchors;
  const seen = new Set<number>();
  for (let i = 0; i < 40; i++) {
    const s = chooseSpawn(w, 'a');
    const k = anchors.findIndex((q) => q.x === s.x && q.y === s.y);
    expect(k).toBeGreaterThanOrEqual(0);
    expect(blockAt(t.blocks, s)).toBeNull();
    expect(zoneAt(t.blocks, s)).toBe(2);
    seen.add(k);
  }
  expect([...seen].sort()).toEqual([0, 1]);
});

test('spawn falls back to the old rule with no crew, all blocks under attack, or no turf', () => {
  const w = makeTestWorld();
  const t = withTurf(w);
  addPlayer(w, 'a', 'Ana');
  expect(chooseSpawn(w, 'a')).toBeDefined(); // no crew
  t.crewOf.set('a', 'crewA');
  t.owner.set(1, 'crewA');
  t.underAttack.add(1);
  expect(chooseSpawn(w, 'a')).toBeDefined(); // all under attack
  w.turf = null;
  expect(chooseSpawn(w, 'a')).toBeDefined();
});

/** Bot b at (0,0) in gang grises, human h 4 m away. True when the bot picks a fight within `secs`. */
function fights(setup: (w: World, t: TurfView) => void, secs = 3): boolean {
  const w = makeTestWorld();
  const t = withTurf(w);
  const h = addPlayer(w, 'h', 'Human');
  const b = addPlayer(w, 'b', 'Bot');
  b.bot = true;
  b.x = 0; b.y = 0; h.x = 4; h.y = 0;
  h.spawnedAt = -100; b.spawnedAt = -100;
  w.bots.set('b', newBotState(b));
  t.gangOf.set('b', 'gang:grises');
  setup(w, t);
  for (let i = 0; i < secs * 30; i++) {
    stepWorld(w, new Map([['h', idle()]]), 1 / 30);
    if (w.bots.get('b')!.goal?.kind === 'fight') return true;
  }
  return false;
}

test('gang bot ignores a human outside its blocks, attacks inside them / carrying / after being shot', () => {
  expect(fights(() => {})).toBe(false); // unowned block
  expect(fights((_w, t) => t.owner.set(1, 'crewA'))).toBe(false); // someone else's block
  expect(fights((_w, t) => t.owner.set(1, 'gang:puente'))).toBe(false); // another gang's block
  expect(fights((_w, t) => t.owner.set(1, 'gang:grises'))).toBe(true); // its own gang's block
  // the curb counts: human on road y=0, 4 m outside block 1 (edge x=60), bot 4 m away
  const curb = (w: World): void => { w.players.get('h')!.x = 64; w.players.get('b')!.x = 60; };
  expect(fights((w, t) => { t.owner.set(1, 'gang:grises'); curb(w); })).toBe(true);
  // out of the zone (20 m from the edge): left alone
  const far = (w: World): void => { w.players.get('h')!.x = 80; w.players.get('b')!.x = 76; };
  expect(fights((w, t) => { t.owner.set(1, 'gang:grises'); far(w); })).toBe(false);
  expect(
    fights((w) => {
      w.players.get('h')!.carrying = { offerId: 'x', dropoff: { x: 0, y: 400, name: 'D' }, payout: 1, deadline: 1e9 };
    }),
  ).toBe(true);
  expect(
    fights((w) => {
      const s = w.bots.get('b')!;
      s.lastAttackerId = 'h';
      s.lastAttackedAt = w.time;
    }),
  ).toBe(true);
});

test('w.turf = null keeps the old hostility: a close human is attacked anywhere', () => {
  const w = makeTestWorld();
  const h = addPlayer(w, 'h', 'Human');
  const b = addPlayer(w, 'b', 'Bot');
  b.bot = true;
  b.x = 0; b.y = 0; h.x = 4; h.y = 0;
  h.spawnedAt = -100; b.spawnedAt = -100;
  w.bots.set('b', newBotState(b));
  expect(w.turf).toBeNull();
  let fought = false;
  for (let i = 0; i < 90 && !fought; i++) {
    stepWorld(w, new Map([['h', idle()]]), 1 / 30);
    fought = w.bots.get('b')!.goal?.kind === 'fight';
  }
  expect(fought).toBe(true);
});
