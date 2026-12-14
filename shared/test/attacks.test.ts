import { expect, test } from 'vitest';
import { idle, makeTestWorld } from './helpers';
import { addPlayer, stepWorld } from '../src/sim/world';
import { cancelAttack, stepAttacks } from '../src/sim/attacks';
import { addBot, addDefender, syncBots } from '../src/sim/bots/population';
import { damagePlayer } from '../src/sim/combat';
import { isFreeCircle } from '../src/sim/spawn';
import { WALKER_RADIUS } from '../src/constants';
import { blockAt, loadBlocks, zoneAt, type Block } from '../src/turf/blockIndex';
import type { GameEvent, Player, PlayerInput, TurfView, Vec, World } from '../src/types';

const sq = (x: number, y: number, h: number) => [
  { x: x - h, y: y - h }, { x: x + h, y: y - h }, { x: x + h, y: y + h }, { x: x - h, y: y + h },
];
const block = (id: number, x: number, y: number, h: number): Block => ({
  id, poly: sq(x, y, h), holes: [], centroid: { x, y }, interiorPoint: { x, y }, anchors: [{ x, y }], area: 4 * h * h, name: `B${id}`, neighbours: [],
});

/**
 * Block 1 (250,250) gang:grises, block 2 (350,250) crewB, block 3 (50,50) crewA, block 4 (250,350) gang:rulos.
 * crewA may attack 1, 2 and 4; crewC may attack 1. The road at x=300 / y=300 lies between blocks.
 */
function setup(defenders = 2, respawnS?: number): { w: World; t: TurfView; cfg: { defenders: number } } {
  const w = makeTestWorld();
  const blocks = loadBlocks({ blocks: [block(1, 250, 250, 40), block(2, 350, 250, 40), block(3, 50, 50, 40), block(4, 250, 350, 40)] });
  const allowed = new Set(['1:crewA', '2:crewA', '4:crewA', '1:crewC']);
  const cfg = { defenders };
  const t: TurfView = {
    blocks,
    owner: new Map([[1, 'gang:grises'], [2, 'crewB'], [3, 'crewA'], [4, 'gang:rulos']]),
    underAttack: new Set(),
    crewOf: new Map(),
    gangOf: new Map(),
    attackable: (b, c) => allowed.has(`${b}:${c}`),
    defenderCount: () => cfg.defenders,
    ...(respawnS === undefined ? {} : { defenderRespawnS: () => respawnS }),
  };
  w.turf = t;
  return { w, t, cfg };
}

function human(w: World, id: string, crew: string | null, at: Vec): Player {
  const p = addPlayer(w, id, id);
  p.x = at.x;
  p.y = at.y;
  if (crew) w.turf!.crewOf.set(id, crew);
  return p;
}

/** Steps n ticks of dt with the given per-player inputs; returns all events. */
function step(w: World, inputs: Record<string, Partial<PlayerInput>>, n = 1, dt = 0.1, each?: () => void): GameEvent[] {
  const ev: GameEvent[] = [];
  for (let i = 0; i < n; i++) {
    each?.();
    ev.push(...stepWorld(w, new Map(Object.entries(inputs).map(([k, v]) => [k, idle(v)])), dt));
  }
  return ev;
}
const of = <K extends GameEvent['type']>(ev: GameEvent[], type: K) => ev.filter((e): e is GameEvent & { type: K } => e.type === type) as (GameEvent & { type: K })[];
const defendersOf = (w: World, b: number) => [...w.players.values()].filter((p) => p.defender?.blockId === b);
const aliveDefenders = (w: World, b: number) => defendersOf(w, b).filter((p) => p.alive);

/** `a` (crewA) presses T once inside block `b` (first input adopts the counter, the second presses). */
function startAttack(w: World, id: string, at: Vec, crew = 'crewA'): GameEvent[] {
  if (!w.players.has(id)) human(w, id, crew, at);
  step(w, { [id]: { take: 0 } }, 1, 0);
  return step(w, { [id]: { take: 1 } }, 1, 0);
}

test('T starts an attack only inside an attackable block; refusals say why and change nothing', () => {
  const { w, t } = setup();
  human(w, 'a', 'crewA', { x: 300, y: 300 }); // on the road
  human(w, 'n', null, { x: 250, y: 250 }); // no crew
  step(w, { a: { take: 0 }, n: { take: 0 } }, 1, 0);
  let ev = step(w, { a: { take: 1 }, n: { take: 1 } }, 1, 0);
  expect(of(ev, 'takeRefused').map((e) => [e.playerId, e.reason]).sort()).toEqual([['a', 'notInBlock'], ['n', 'noCrew']]);
  w.players.get('a')!.x = 50; w.players.get('a')!.y = 50; // own block 3: not attackable
  ev = step(w, { a: { take: 2 } }, 1, 0);
  expect(of(ev, 'takeRefused')).toEqual([{ type: 'takeRefused', playerId: 'a', reason: 'notAttackable' }]);
  expect(w.attacks.size).toBe(0);
  expect(t.underAttack.size).toBe(0);
  expect(defendersOf(w, 3)).toHaveLength(0);
  w.players.get('a')!.x = 260; w.players.get('a')!.y = 240; // block 1 (gang, neighbour)
  ev = step(w, { a: { take: 3 } }, 1, 0);
  expect(of(ev, 'attackStarted')).toEqual([{ type: 'attackStarted', blockId: 1, attackerCrew: 'crewA', ownerId: 'gang:grises' }]);
  const a = w.attacks.get(1)!;
  expect(a).toMatchObject({ blockId: 1, attackerCrew: 'crewA', ownerId: 'gang:grises', progress: 0, maxProgress: 0, startedAt: w.time });
  expect(t.underAttack.has(1)).toBe(true);
  const defs = defendersOf(w, 1);
  expect(defs.map((p) => p.id).sort()).toEqual(['def:1:1', 'def:1:2']);
  for (const d of defs) {
    expect(d.bot).toBe(true);
    expect(blockAt(t.blocks, d)).toBe(1);
    expect(w.bots.get(d.id)?.goal).toEqual({ kind: 'defend', blockId: 1 });
  }
});

test('a dead player or a bot never starts an attack; no turf means T is ignored', () => {
  const { w } = setup();
  const a = human(w, 'a', 'crewA', { x: 250, y: 250 });
  step(w, { a: { take: 0 } }, 1, 0);
  a.alive = false;
  a.respawnT = 99;
  const ev = step(w, { a: { take: 1 } }, 1, 0);
  expect(of(ev, 'takeRefused')).toEqual([{ type: 'takeRefused', playerId: 'a', reason: 'dead' }]);
  expect(w.attacks.size).toBe(0);
  const w2 = makeTestWorld();
  human(w2, 'a', null, { x: 250, y: 250 });
  step(w2, { a: { take: 0 } }, 1, 0);
  expect(step(w2, { a: { take: 1 } }, 1, 0).filter((e) => e.type === 'takeRefused' || e.type === 'attackStarted')).toEqual([]);
  expect(w2.attacks.size).toBe(0);
});

test('one attack per crew and per block', () => {
  const { w } = setup();
  startAttack(w, 'a', { x: 250, y: 250 });
  human(w, 'a2', 'crewA', { x: 250, y: 350 }); // block 4, attackable by crewA, but crewA is busy
  human(w, 'c', 'crewC', { x: 240, y: 260 }); // block 1, already under attack
  step(w, { a2: { take: 0 }, c: { take: 0 } }, 1, 0);
  const ev = step(w, { a2: { take: 1 }, c: { take: 1 } }, 1, 0);
  expect(of(ev, 'takeRefused').map((e) => [e.playerId, e.reason]).sort()).toEqual([['a2', 'crewBusy'], ['c', 'blockBusy']]);
  expect([...w.attacks.keys()]).toEqual([1]);
  cancelAttack(w, 1);
  expect(of(step(w, { a2: { take: 2 } }, 1, 0), 'attackStarted').map((e) => e.blockId)).toEqual([4]);
});

test('progress: +1/s while attackers outnumber defenders, pause when equal, -1/s when outnumbered; only members inside count', () => {
  const { w } = setup(0);
  startAttack(w, 'a', { x: 340, y: 250 }); // block 2, owned by crewB
  const at = w.attacks.get(2)!;
  step(w, {}, 50);
  expect(at.progress).toBeCloseTo(5, 6);
  human(w, 'b', 'crewB', { x: 300, y: 250 }); // owner, on the road: not inside
  human(w, 'x', 'crewC', { x: 360, y: 260 }); // another crew inside: does not count
  step(w, {}, 10);
  expect(at.progress).toBeCloseTo(6, 6);
  w.players.get('b')!.x = 360; // now inside: 1 vs 1
  step(w, {}, 30);
  expect(at.progress).toBeCloseTo(6, 6);
  human(w, 'b2', 'crewB', { x: 370, y: 240 }); // 1 vs 2
  step(w, {}, 20);
  expect(at.progress).toBeCloseTo(4, 6);
  expect(at.maxProgress).toBeCloseTo(6, 6);
  human(w, 'a2', 'crewA', { x: 330, y: 260 });
  human(w, 'a3', 'crewA', { x: 330, y: 240 }); // 3 vs 2
  step(w, {}, 10);
  expect(at.progress).toBeCloseTo(5, 6);
  w.players.get('a3')!.away = true; // away players do not count: 2 vs 2
  step(w, {}, 10);
  expect(at.progress).toBeCloseTo(5, 6);
});

test('each attacker death inside the block costs 10 s (also through stepWorld); progress never goes below 0', () => {
  const { w } = setup(0);
  startAttack(w, 'a', { x: 250, y: 250 });
  human(w, 'a2', 'crewA', { x: 240, y: 240 });
  const at = w.attacks.get(1)!;
  at.progress = 15;
  at.maxProgress = 15;
  stepAttacks(w, 0, damagePlayer(w, 'a2', 1000, null, 'explosion'));
  expect(at.progress).toBeCloseTo(5, 6);
  // through stepWorld: a car explodes next to a (a2 is dead, a is the only attacker)
  const a = w.players.get('a')!;
  a.health = 10;
  w.cars.set('boom', { id: 'boom', x: 252, y: 250, angle: 0, speed: 0, health: 0, driverId: null, ai: null, burning: true, burnT: 0.01 });
  at.progress = 30;
  const ev = step(w, {}, 1, 0.05);
  expect(of(ev, 'killed').map((e) => e.victimId)).toEqual(['a']);
  expect(at.progress).toBeCloseTo(20, 6); // -10, and nobody alive inside: no gain this tick
  // a death outside the block costs nothing
  human(w, 'a4', 'crewA', { x: 300, y: 300 });
  stepAttacks(w, 0, damagePlayer(w, 'a4', 1000, null, 'explosion'));
  expect(at.progress).toBeCloseTo(20, 6);
});

test('fails with zero after progress, with timeout at 3 min, or abandoned after 15 s with no attacker inside', () => {
  // zero
  {
    const { w, t } = setup(0);
    startAttack(w, 'a', { x: 340, y: 250 });
    step(w, {}, 20); // progress 2
    human(w, 'b', 'crewB', { x: 360, y: 250 });
    human(w, 'b2', 'crewB', { x: 370, y: 250 });
    let ev = step(w, {}, 19);
    expect(of(ev, 'attackFailed')).toEqual([]);
    ev = step(w, {}, 2);
    expect(of(ev, 'attackFailed')).toEqual([{ type: 'attackFailed', blockId: 2, attackerCrew: 'crewA', reason: 'zero' }]);
    expect(w.attacks.size).toBe(0);
    expect(t.underAttack.size).toBe(0);
  }
  // timeout: held at 1 vs 1 (progress stays 0, so never 'zero')
  {
    const { w } = setup(0);
    human(w, 'b', 'crewB', { x: 360, y: 250 });
    startAttack(w, 'a', { x: 340, y: 250 });
    const t0 = w.time;
    let ev = step(w, {}, 1795);
    expect(of(ev, 'attackFailed')).toEqual([]);
    ev = step(w, {}, 10);
    expect(of(ev, 'attackFailed').map((e) => e.reason)).toEqual(['timeout']);
    expect(w.time - t0).toBeGreaterThanOrEqual(180);
  }
  // abandoned
  {
    const { w } = setup(0);
    startAttack(w, 'a', { x: 250, y: 250 });
    step(w, {}, 20);
    const a = w.players.get('a')!;
    a.x = 300; a.y = 300; // on the road
    let ev = step(w, {}, 148);
    expect(of(ev, 'attackFailed')).toEqual([]);
    expect(w.attacks.get(1)!.progress).toBeCloseTo(2, 6); // nobody inside on either side: paused
    ev = step(w, {}, 3);
    expect(of(ev, 'attackFailed').map((e) => e.reason)).toEqual(['abandoned']);
  }
});

test('win: progress reaches 60 -> attackWon (the server flips ownership), defenders despawn', () => {
  const { w, t } = setup(2);
  startAttack(w, 'a', { x: 250, y: 250 });
  for (const d of defendersOf(w, 1)) damagePlayer(w, d.id, 1000, 'a', 'pistol');
  const at = w.attacks.get(1)!;
  at.progress = 59;
  const ev = step(w, {}, 11);
  expect(of(ev, 'attackWon')).toEqual([{ type: 'attackWon', blockId: 1, attackerCrew: 'crewA', ownerId: 'gang:grises' }]);
  expect(of(ev, 'attackFailed')).toEqual([]);
  expect(w.attacks.size).toBe(0);
  expect(t.underAttack.size).toBe(0);
  expect(defendersOf(w, 1)).toHaveLength(0);
  expect(t.owner.get(1)).toBe('gang:grises'); // the sim never changes ownership itself
});

test('a full 60 s hold with no defenders wins at 60 s', () => {
  const { w } = setup(0);
  startAttack(w, 'a', { x: 250, y: 250 });
  let ev = step(w, {}, 598);
  expect(of(ev, 'attackWon')).toEqual([]);
  ev = step(w, {}, 3);
  expect(of(ev, 'attackWon')).toHaveLength(1);
});

test('defenders: count at start, one respawn per 20 s up to the count, dead bodies removed, never above the count', () => {
  const { w, t } = setup(3);
  startAttack(w, 'a', { x: 250, y: 250 });
  const a = w.players.get('a')!;
  const keep = (): void => { a.health = 100; };
  expect(aliveDefenders(w, 1)).toHaveLength(3);
  damagePlayer(w, 'def:1:1', 1000, 'a', 'pistol');
  damagePlayer(w, 'def:1:2', 1000, 'a', 'pistol');
  step(w, {}, 51, 0.1, keep);
  expect(w.players.has('def:1:1')).toBe(false); // body gone after the respawn delay
  step(w, {}, 144, 0.1, keep); // 19.5 s
  expect(aliveDefenders(w, 1)).toHaveLength(1);
  step(w, {}, 10, 0.1, keep); // 20.5 s
  expect(aliveDefenders(w, 1)).toHaveLength(2);
  const fresh = aliveDefenders(w, 1).find((p) => p.id !== 'def:1:3')!;
  expect(blockAt(t.blocks, fresh)).toBe(1);
  step(w, {}, 200, 0.1, keep); // 40.5 s
  expect(aliveDefenders(w, 1)).toHaveLength(3);
  for (let i = 0; i < 30; i++) {
    step(w, {}, 10, 0.1, keep);
    expect(defendersOf(w, 1).length).toBeLessThanOrEqual(3);
  }
});

test('the respawn interval is read from the turf view when the attack starts (bot-gang blocks: 30 s)', () => {
  const { w } = setup(1, 30);
  startAttack(w, 'a', { x: 250, y: 250 });
  const a = w.players.get('a')!;
  const keep = (): void => { a.health = 100; };
  expect(w.attacks.get(1)!.respawnS).toBe(30);
  expect(aliveDefenders(w, 1)).toHaveLength(1);
  damagePlayer(w, 'def:1:1', 1000, 'a', 'pistol');
  step(w, {}, 295, 0.1, keep); // 29.5 s
  expect(aliveDefenders(w, 1)).toHaveLength(0);
  step(w, {}, 10, 0.1, keep); // 30.5 s
  expect(aliveDefenders(w, 1)).toHaveLength(1);
});

test('defender bots are not roaming participants: syncBots and removeBot ignore them; ids def:<block>:<n>', () => {
  const { w } = setup();
  human(w, 'a', 'crewA', { x: 250, y: 250 });
  const d1 = addDefender(w, 1, 'gang:grises');
  const d2 = addDefender(w, 1, 'gang:grises');
  expect([d1.id, d2.id]).toEqual(['def:1:1', 'def:1:2']);
  expect(d1.defender).toEqual({ blockId: 1, ownerId: 'gang:grises' });
  syncBots(w, 1);
  const roaming = [...w.players.values()].filter((p) => p.bot && !p.defender);
  expect(roaming).toHaveLength(5);
  syncBots(w, 6);
  expect([...w.players.values()].filter((p) => p.bot && !p.defender)).toHaveLength(0);
  expect(defendersOf(w, 1)).toHaveLength(2);
});

test('cancelAttack and an ownership change mid-attack end it cleanly: defenders despawn, no crash', () => {
  const { w, t } = setup(2);
  startAttack(w, 'a', { x: 250, y: 250 });
  expect(cancelAttack(w, 1)).toEqual([{ type: 'attackFailed', blockId: 1, attackerCrew: 'crewA', reason: 'cancelled' }]);
  expect(cancelAttack(w, 1)).toEqual([]);
  expect(cancelAttack(w, 99)).toEqual([]);
  expect(defendersOf(w, 1)).toHaveLength(0);
  expect(t.underAttack.size).toBe(0);
  step(w, {}, 5);
  // the owner changes without a cancel call (the sim notices on its next step)
  expect(of(step(w, { a: { take: 2 } }, 1, 0), 'attackStarted')).toHaveLength(1);
  t.owner.set(1, 'gang:rulos');
  const ev = step(w, {}, 1);
  expect(of(ev, 'attackFailed').map((e) => e.reason)).toEqual(['cancelled']);
  expect(defendersOf(w, 1)).toHaveLength(0);
  expect(w.attacks.size).toBe(0);
  step(w, {}, 20);
  expect(of(step(w, { a: { take: 3 } }, 1, 0), 'attackStarted')[0]?.ownerId).toBe('gang:rulos');
});

test('T spam during an attack is refused and changes nothing; several presses between ticks count once', () => {
  const { w } = setup(0);
  startAttack(w, 'a', { x: 250, y: 250 });
  const at = w.attacks.get(1)!;
  const started = at.startedAt;
  let take = 1;
  const ev: GameEvent[] = [];
  for (let i = 0; i < 40; i++) {
    take += 5;
    ev.push(...step(w, { a: { take } }));
  }
  expect(of(ev, 'attackStarted')).toEqual([]);
  expect(of(ev, 'takeRefused')).toHaveLength(40);
  expect(w.attacks.size).toBe(1);
  expect(w.attacks.get(1)).toBe(at);
  expect(at.startedAt).toBe(started);
  expect(at.progress).toBeCloseTo(4, 6);
});

test('defenders stay in their block zone, fight attackers in it, ignore them outside', () => {
  const { w, t } = setup(2);
  startAttack(w, 'a', { x: 250, y: 250 });
  const a = w.players.get('a')!;
  const keep = (): void => { a.health = 100; };
  let shots = 0;
  for (let i = 0; i < 300; i++) {
    const ev = step(w, {}, 1, 0.1, keep);
    shots += ev.filter((e) => e.type === 'shot' && e.shooterId.startsWith('def:')).length;
    for (const d of aliveDefenders(w, 1)) expect(zoneAt(t.blocks, d)).toBe(1);
  }
  expect(shots).toBeGreaterThan(0);
  a.x = 195; a.y = 250; // 15 m left of the block: outside its zone
  expect(zoneAt(t.blocks, a)).toBeNull();
  step(w, {}, 5, 0.1, keep);
  let outside = 0;
  for (let i = 0; i < 90; i++) {
    const ev = step(w, {}, 1, 0.1, keep);
    outside += ev.filter((e) => e.type === 'shot' && e.shooterId.startsWith('def:')).length;
    for (const d of aliveDefenders(w, 1)) expect(zoneAt(t.blocks, d)).toBe(1);
  }
  expect(outside).toBe(0);
  // pushed out with nobody to fight: walks back in
  a.away = true;
  const d = aliveDefenders(w, 1)[0]!;
  d.x = 250; d.y = 190; // the far side of road y=200, 20 m below the block: out of every zone
  expect(zoneAt(t.blocks, d)).toBeNull();
  step(w, {}, 60, 0.1, keep);
  expect(zoneAt(t.blocks, d)).toBe(1);
});

test('a crew member on the curb of a block (outside its polygon, within ZONE_REACH_M) is inside it: T, progress, death penalty', () => {
  const { w, t } = setup(0);
  const a = human(w, 'a', 'crewA', { x: 250, y: 205 }); // on road y=200, 5 m below block 1
  expect(blockAt(t.blocks, a)).toBeNull();
  step(w, { a: { take: 0 } }, 1, 0);
  const ev = step(w, { a: { take: 1 } }, 1, 0);
  expect(of(ev, 'attackStarted').map((e) => e.blockId)).toEqual([1]);
  const at = w.attacks.get(1)!;
  step(w, {}, 50);
  expect(at.progress).toBeCloseTo(5, 6); // counted as inside while standing on the curb
  expect(Math.hypot(a.x - 250, a.y - 205)).toBeLessThan(0.5); // physics ran; no teleport
  human(w, 'a2', 'crewA', { x: 205, y: 250 }); // the left curb
  at.progress = 15;
  at.maxProgress = 15;
  stepAttacks(w, 0, damagePlayer(w, 'a2', 1000, null, 'explosion'));
  expect(at.progress).toBeCloseTo(5, 6);
});

test('defenders spawn at the block anchors (distinct ones first) and walk back towards the nearest one; always standable', () => {
  const { w, t } = setup(2);
  const b1 = t.blocks.byId.get(1)!;
  b1.anchors = [{ x: 250, y: 205 }, { x: 205, y: 250 }];
  startAttack(w, 'a', { x: 256, y: 205 }); // near anchor 0, not on it
  w.players.get('a')!.away = true;
  const at = (p: Vec) => b1.anchors.findIndex((q) => q.x === p.x && q.y === p.y);
  const defs = aliveDefenders(w, 1);
  expect(defs.map(at).sort()).toEqual([0, 1]);
  const d = defs[0]!;
  d.x = 320; d.y = 200; // block 2's zone, on the road towards anchor 0
  const start = Math.hypot(d.x - 250, d.y - 205);
  step(w, {}, 100);
  expect(zoneAt(t.blocks, d)).toBe(1);
  expect(Math.hypot(d.x - 250, d.y - 205)).toBeLessThan(start);
  expect(isFreeCircle(w.map, d, WALKER_RADIUS)).toBe(true);
});

test('roaming bots do not hunt defender bots', () => {
  const { w, t } = setup(2);
  startAttack(w, 'a', { x: 280, y: 280 });
  const a = w.players.get('a')!;
  a.away = true; // defenders have nobody to fight and stand still
  const bot = addBot(w);
  t.gangOf.set(bot.id, 'gang:rulos');
  const d = defendersOf(w, 1)[0]!;
  bot.x = d.x + 4; bot.y = d.y;
  step(w, {}, 35, 0.1, () => { bot.x = d.x + 4; bot.y = d.y; }); // past the defender's respawn grace
  let botShots = 0;
  for (let i = 0; i < 60; i++) {
    const ev = step(w, {}, 1, 0.1, () => { a.health = 100; bot.x = d.x + 4; bot.y = d.y; });
    botShots += ev.filter((e) => e.type === 'shot' && e.shooterId === bot.id || e.type === 'punch' && e.attackerId === bot.id).length;
  }
  expect(botShots).toBe(0);
});

test('deterministic: the same seed and inputs give the same attack, defenders and events', () => {
  const run = (): string => {
    const { w } = setup(2);
    const out: unknown[] = [startAttack(w, 'a', { x: 250, y: 250 })];
    const a = w.players.get('a')!;
    for (let i = 0; i < 40; i++) {
      out.push(step(w, {}, 5, 0.1, () => { a.health = Math.max(a.health, 30); }));
      out.push(defendersOf(w, 1).map((p) => [p.id, p.x, p.y, p.alive]), w.attacks.get(1)?.progress);
    }
    return JSON.stringify(out);
  };
  expect(run()).toBe(run());
});
