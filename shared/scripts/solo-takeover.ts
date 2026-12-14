/**
 * Headless solo-takeover balance measure (docs/playtest-notes.md "Fix round 2: solo balance", reproduced against the sim).
 * One human ("Solo", crew Solitario, alone), 24 start rounds + one ammo box (+24), no vest, 100 hp. T on a curb anchor of a
 * bot-gang block (1 defender, GANG_DEFENDER_RESPAWN_S), then: aim at and shoot the nearest defender (one pistol click every
 * 0.4 s, like a human), walk toward it while health > 60, stand still and keep shooting when <= 60.
 * Usage (repo root): npm run solo-takeover -w shared -- [tries=5] [respawnS=GANG_DEFENDER_RESPAWN_S]
 */
import { readFileSync } from 'node:fs';
import { addPlayer, createWorld, stepWorld } from '../src/sim/world';
import { syncBots } from '../src/sim/bots/population';
import { loadGameMap } from '../src/gameMap';
import { loadBlocks, type Block } from '../src/turf/blockIndex';
import { GANG_DEFENDERS, GANG_DEFENDER_RESPAWN_S, SIM_HZ, START_AMMO, ATTACK_MAX_S } from '../src/constants';
import type { PlayerInput, TurfView } from '../src/types';

const tries = Number(process.argv[2] ?? 5);
const respawnS = Number(process.argv[3] ?? GANG_DEFENDER_RESPAWN_S);
const DT = 1 / SIM_HZ;
const read = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8'));
const blocks = loadBlocks(read('blocks.json') as { blocks: Block[] });
const map = loadGameMap(read('martinez.json'));
const idle = (o: Partial<PlayerInput>): PlayerInput => ({ up: false, down: false, left: false, right: false, fire: false, aim: 0, use: 0, start: 0, take: 0, ...o });

console.log(`solo takeover, ${tries} fresh bot-gang blocks, defenders ${GANG_DEFENDERS}, respawn ${respawnS} s`);
let wins = 0;
for (let k = 0; k < tries; k++) {
  const target = blocks.blocks[Math.floor(((k + 0.5) / tries) * blocks.blocks.length)]!;
  const home = blocks.blocks.find((b) => b.id !== target.id && b.neighbours.includes(target.id)) ?? blocks.blocks[0]!;
  const w = createWorld(map, 100 + k);
  const owner = new Map<number, string>(blocks.blocks.map((b) => [b.id, 'gang:rulos']));
  owner.set(home.id, 'solitario');
  w.turf = {
    blocks, owner, underAttack: new Set(), crewOf: new Map([['S', 'solitario']]), gangOf: new Map(),
    attackable: (b, c) => c === 'solitario' && b === target.id,
    defenderCount: () => GANG_DEFENDERS,
    defenderRespawnS: () => respawnS,
  } satisfies TurfView;
  const post = target.anchors[0]!;
  const h = addPlayer(w, 'S', 'Solo', { x: post.x, y: post.y });
  h.ammo = START_AMMO + 24;
  syncBots(w, 1);
  stepWorld(w, new Map([['S', idle({})]]), 0);
  let take = 0;
  let result = 'timeout';
  let t = 0;
  let deaths = 0;
  let wasAlive = true;
  for (let i = 0; i < (ATTACK_MAX_S + 30) * SIM_HZ; i++) {
    if (i === SIM_HZ) take = 1;
    if (!h.alive) {
      if (wasAlive) deaths++;
      wasAlive = false;
      stepWorld(w, new Map([['S', idle({ take })]]), DT);
      if (h.alive) { wasAlive = true; h.x = post.x; h.y = post.y; }
      continue;
    }
    let aim = h.angle, fire = false, bd = Infinity, tx = 0, ty = 0;
    for (const d of w.players.values()) {
      if (d.defender?.blockId !== target.id || !d.alive) continue;
      const r = Math.hypot(d.x - h.x, d.y - h.y);
      if (r < bd) { bd = r; aim = Math.atan2(d.y - h.y, d.x - h.x); tx = d.x; ty = d.y; }
    }
    if (bd < 30 && Math.floor(i * DT / 0.4) !== Math.floor((i - 1) * DT / 0.4)) fire = true;
    const go = bd < Infinity && bd > 8 && h.health > 60;
    const inp = idle({ take, aim, fire, right: go && tx > h.x + 1, left: go && tx < h.x - 1, down: go && ty > h.y + 1, up: go && ty < h.y - 1 });
    const ev = stepWorld(w, new Map([['S', inp]]), DT);
    let end = false;
    for (const e of ev) {
      if (e.type === 'attackWon') { result = 'won'; end = true; }
      else if (e.type === 'attackFailed') { result = `failed (${e.reason})`; end = true; }
    }
    const a = w.attacks.get(target.id);
    if (a) t = w.time - a.startedAt;
    if (end) break;
  }
  if (result === 'won') wins++;
  console.log(`try ${k + 1}: block ${target.id} ${result} after ${t.toFixed(0)} s, deaths ${deaths}, hp ${Math.round(h.health)}`);
}
console.log(`wins ${wins}/${tries}`);
