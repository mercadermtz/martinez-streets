import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { idle } from './helpers';
import { addPlayer, createWorld, stepWorld } from '../src/sim/world';
import { syncBots } from '../src/sim/bots/population';
import { loadGameMap } from '../src/gameMap';
import { SIM_HZ } from '../src/constants';
import { blockAt, loadBlocks, zoneAt, type Block } from '../src/turf/blockIndex';
import { isSolid } from '../src/collision';
import type { TurfView } from '../src/types';

const DT = 1 / SIM_HZ;
const read = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8'));

test('real map + ~820 blocks + 1 human + 5 bots + a live attack with defenders: 900 s of sim stays inside the budget; the attack really plays out', () => {
  const blocks = loadBlocks(read('blocks.json') as { blocks: Block[] });
  expect(blocks.blocks.length).toBeGreaterThan(700);
  const w = createWorld(loadGameMap(read('martinez.json')), 7);
  // The human's crew owns block `mine`; it attacks the (bot-gang) neighbour `target`.
  const mine = blocks.blocks.find((b) => b.neighbours.length > 0)!;
  const target = blocks.byId.get(mine.neighbours[0]!)!;
  const owner = new Map<number, string>(blocks.blocks.map((b) => [b.id, 'gang:grises']));
  owner.set(mine.id, 'crewA');
  const t: TurfView = {
    blocks, owner, underAttack: new Set(), crewOf: new Map([['A', 'crewA']]), gangOf: new Map(),
    attackable: (b, c) => c === 'crewA' && b === target.id,
    defenderCount: () => 2,
  };
  w.turf = t;
  // Stands on one of the target's anchors (a standable curb point) once; from then on physics moves it, no teleport.
  const post = target.anchors[0]!;
  const h = addPlayer(w, 'A', 'A', { x: post.x, y: post.y });
  syncBots(w, 1);
  expect([...w.players.values()].filter((p) => p.bot && !p.defender)).toHaveLength(5);
  stepWorld(w, new Map([['A', idle()]]), 0);
  let take = 0;
  let started = 0;
  let ticksUnderAttack = 0;
  let ticksInside = 0;
  let maxProgress = 0;
  let respawns = 0;
  const ends: string[] = [];
  const t0 = performance.now();
  for (let i = 0; i < 900 * SIM_HZ; i++) {
    if (!h.alive) {
      // a respawn lands in the crew's own block: walk-in is not simulated, so put it back on the post once
      stepWorld(w, new Map([['A', idle({ take })]]), DT);
      if (h.alive) { h.x = post.x; h.y = post.y; respawns++; }
      continue;
    }
    if (!w.attacks.has(target.id)) { take++; started++; }
    h.ammo = 99; // a stocked attacker: it shoots back at the nearest defender in sight
    let aim = h.angle;
    let fire = false;
    let bd = Infinity;
    for (const d of w.players.values()) {
      if (d.defender?.blockId !== target.id || !d.alive) continue;
      const r = Math.hypot(d.x - h.x, d.y - h.y);
      if (r < bd && r < 30) { bd = r; aim = Math.atan2(d.y - h.y, d.x - h.x); fire = true; }
    }
    const ev = stepWorld(w, new Map([['A', idle({ take, aim, fire })]]), DT);
    for (const e of ev) if (e.type === 'attackWon') ends.push('won'); else if (e.type === 'attackFailed') ends.push(e.reason);
    const a = w.attacks.get(target.id);
    if (a) { ticksUnderAttack++; maxProgress = Math.max(maxProgress, a.progress); }
    if (zoneAt(blocks, h) === target.id) ticksInside++;
  }
  const ms = performance.now() - t0;
  console.log(`perf: 900 s with ${blocks.blocks.length} blocks, 5 bots and an attack from an anchor (${started} started, ${ticksUnderAttack} ticks live, ends ${JSON.stringify(ends)}, max progress ${maxProgress.toFixed(1)}, ${respawns} respawns, inside ${(ticksInside / (900 * SIM_HZ) * 100).toFixed(0)} %) in ${ms.toFixed(0)} ms`);
  expect(started).toBeGreaterThan(0);
  expect(ticksUnderAttack).toBeGreaterThan(900 * SIM_HZ * 0.5); // an attack with defenders really ran
  expect(maxProgress).toBeGreaterThan(0); // standing on the curb counted as inside
  expect(ends.length).toBeGreaterThan(0); // and it resolved by the rules (won, or failed: zero / timeout / abandoned)
  expect(ms).toBeLessThan(6000);
}, 20_000);

test('zoneAt stays cheap: 1e5 lookups at walkable points of the real map', () => {
  const blocks = loadBlocks(read('blocks.json') as { blocks: Block[] });
  const map = loadGameMap(read('martinez.json'));
  const bb = map.data.bounds;
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; pts.length < 100_000; i++) {
    const p = { x: bb.minX + (((i * 7919) % 100003) / 100003) * (bb.maxX - bb.minX), y: bb.minY + (((i * 104729) % 99991) / 99991) * (bb.maxY - bb.minY) };
    if (!isSolid(map.collision, p)) pts.push(p);
  }
  for (let i = 0; i < 2000; i++) zoneAt(blocks, pts[i]!); // warm-up
  let hits = 0;
  const t0 = performance.now();
  for (const p of pts) if (zoneAt(blocks, p) !== null) hits++;
  const ms = performance.now() - t0;
  console.log(`perf: 1e5 zoneAt at walkable points in ${ms.toFixed(0)} ms (${((hits / pts.length) * 100).toFixed(1)} % in a zone)`);
  expect(hits / pts.length).toBeGreaterThanOrEqual(0.95);
  expect(ms).toBeLessThan(200);
});

test('blockAt stays a grid lookup: a 1e5-point sweep over the real blocks is cheap', () => {
  const blocks = loadBlocks(read('blocks.json') as { blocks: Block[] });
  let hits = 0;
  const t0 = performance.now();
  for (let i = 0; i < 100_000; i++) {
    if (blockAt(blocks, { x: ((i * 7919) % 6000) - 3000, y: ((i * 104729) % 6000) - 3000 }) !== null) hits++;
  }
  const ms = performance.now() - t0;
  console.log(`perf: 1e5 blockAt in ${ms.toFixed(0)} ms (${hits} inside a block)`);
  expect(ms).toBeLessThan(1000); // < 10 us per lookup
});
