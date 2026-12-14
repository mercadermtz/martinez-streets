import { expect, test } from 'vitest';
import { makeTestWorld } from './helpers';
import { BOT_NAMES, ROUND_PARTICIPANTS, addBot, removeBot, syncBots } from '../src/sim/bots/population';
import { addPlayer } from '../src/sim/world';
import type { World } from '../src/types';

const bots = (w: World) => Array.from(w.players.values()).filter((p) => p.bot);

test('0 humans → 6 bots; 2 humans → 4; 4 humans → 2', () => {
  for (const [humans, expected] of [[0, 6], [2, 4], [4, 2]] as const) {
    const w = makeTestWorld();
    for (let i = 0; i < humans; i++) addPlayer(w, `h${i}`, `H${i}`);
    syncBots(w, humans);
    expect(bots(w).length).toBe(expected);
    expect(w.players.size).toBe(ROUND_PARTICIPANTS);
  }
});

test('syncBots removes bots when humans join and never goes below 0', () => {
  const w = makeTestWorld();
  syncBots(w, 0);
  addPlayer(w, 'h0', 'H0');
  syncBots(w, 1);
  expect(bots(w).length).toBe(5);
  syncBots(w, 9);
  expect(bots(w).length).toBe(0);
});

test('removeBot removes the bot with the least cash and drops its package', () => {
  const w = makeTestWorld();
  syncBots(w, 0);
  for (const b of bots(w)) b.cash = 100;
  const poor = w.players.get('bot:3')!;
  poor.cash = 5;
  poor.carrying = { id: 'k', dropoff: { x: 50, y: 50, name: 'D' }, payout: 10, deadline: 999 } as never;
  const events = removeBot(w);
  expect(w.players.has('bot:3')).toBe(false);
  expect(w.bots.has('bot:3')).toBe(false);
  expect(w.players.size).toBe(5);
  expect(events.length).toBeGreaterThan(0);
  expect(w.drops.size).toBe(1);
});

test('removeBot ties go to the highest N', () => {
  const w = makeTestWorld();
  syncBots(w, 0);
  removeBot(w);
  expect(w.players.has('bot:6')).toBe(false);
  expect(w.players.has('bot:5')).toBe(true);
});

test('bot names and ids follow BOT_NAMES order and are reused after removal', () => {
  const w = makeTestWorld();
  const a = addBot(w);
  const b = addBot(w);
  expect([a.id, a.name]).toEqual(['bot:1', BOT_NAMES[0]]);
  expect([b.id, b.name]).toEqual(['bot:2', BOT_NAMES[1]]);
  expect(BOT_NAMES).toEqual(['Tito (bot)', 'Pocho (bot)', 'Chiqui (bot)', 'Ruso (bot)', 'Flaco (bot)', 'Negra (bot)']);
  expect(a.bot).toBe(true);
  expect(w.bots.has('bot:1')).toBe(true);
  w.players.get('bot:1')!.cash = -1; // least cash
  removeBot(w);
  expect(w.players.has('bot:1')).toBe(false);
  expect(addBot(w).id).toBe('bot:1');
});
