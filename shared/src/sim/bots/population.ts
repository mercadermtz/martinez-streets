import { ROUND_PARTICIPANTS } from '../../constants';
import type { GameEvent, Player, Vec, World } from '../../types';
import { anchorsOf, blockById } from '../../turf/blockIndex';
import { addPlayer, removePlayer } from '../world';
import { newBotState } from './brain';

export { ROUND_PARTICIPANTS };

/** Names of bots bot:1 … bot:6, in order of use. */
export const BOT_NAMES: readonly string[] = ['Tito (bot)', 'Pocho (bot)', 'Chiqui (bot)', 'Ruso (bot)', 'Flaco (bot)', 'Negra (bot)'];

const botId = (n: number): string => `bot:${n}`;

/** Adds the bot with the lowest free N (1…6) and its matching name. */
export function addBot(w: World): Player {
  let n = 1;
  while (w.players.has(botId(n)) && n < BOT_NAMES.length) n++;
  const id = botId(n);
  const p = addPlayer(w, id, BOT_NAMES[n - 1] ?? `Bot ${n}`);
  p.bot = true;
  if (!w.bots.has(id)) w.bots.set(id, newBotState(p));
  return p;
}

/** Removes the bot with the least cash (ties: highest N); its package drops. */
export function removeBot(w: World): GameEvent[] {
  let worst: { id: string; cash: number; n: number } | null = null;
  for (const p of w.players.values()) {
    if (!p.bot || p.defender) continue;
    const n = Number(p.id.slice(4)) || 0;
    if (!worst || p.cash < worst.cash || (p.cash === worst.cash && n > worst.n)) worst = { id: p.id, cash: p.cash, n };
  }
  return worst ? removePlayer(w, worst.id) : [];
}

/** Adds/removes roaming bots until humans + roaming bots = ROUND_PARTICIPANTS (never below 0). Block defenders are not counted. */
export function syncBots(w: World, humans: number): GameEvent[] {
  const events: GameEvent[] = [];
  let count = 0;
  for (const p of w.players.values()) if (p.bot && !p.defender) count++;
  const want = Math.max(0, ROUND_PARTICIPANTS - humans);
  while (count < want) { addBot(w); count++; }
  while (count > want) { events.push(...removeBot(w)); count--; }
  return events;
}

export const DEFENDER_NAME = 'Defensor (bot)';

/** Clearance under which another player stands "on" an anchor. */
const ANCHOR_TAKEN_M = 1;

/**
 * Where a defender of `blockId` (re)spawns: one of the block's standable anchors (w.rng), preferring one nobody stands
 * on, so a block's defenders spread around its curb.
 */
function defenderSpot(w: World, blockId: number): Vec {
  const anchors = anchorsOf(blockById(w.turf!.blocks, blockId));
  const free = anchors.filter((a) => {
    for (const o of w.players.values()) if (o.alive && Math.hypot(o.x - a.x, o.y - a.y) < ANCHOR_TAKEN_M) return false;
    return true;
  });
  const a = w.rng.pick(free.length > 0 ? free : anchors);
  return { x: a.x, y: a.y };
}

/**
 * Adds a bot defender of `blockId` for its owner `ownerId`, at one of the block's anchors: id `def:<blockId>:<n>` (lowest free n),
 * brain goal `defend`. Defenders are not roaming participants (syncBots/removeBot skip them). Needs `w.turf`.
 */
export function addDefender(w: World, blockId: number, ownerId: string): Player {
  let n = 1;
  while (w.players.has(`def:${blockId}:${n}`)) n++;
  const id = `def:${blockId}:${n}`;
  const p = addPlayer(w, id, DEFENDER_NAME, defenderSpot(w, blockId));
  p.bot = true;
  p.defender = { blockId, ownerId };
  const s = newBotState(p);
  s.goal = { kind: 'defend', blockId };
  w.bots.set(id, s);
  return p;
}
