import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { idle } from './helpers';
import { addPlayer, createWorld, stepWorld } from '../src/sim/world';
import { syncBots } from '../src/sim/bots/population';
import { loadGameMap } from '../src/gameMap';
import { SIM_HZ } from '../src/constants';

const DT = 1 / SIM_HZ;

test('a 900 s playing round with 1 idle human + 5 bots stays inside the tick budget', () => {
  const data = JSON.parse(readFileSync(new URL('../data/martinez.json', import.meta.url), 'utf8'));
  const w = createWorld(loadGameMap(data), 7);
  const h = addPlayer(w, 'A', 'A');
  const g = w.map.graph;
  h.x = g.xs[Math.floor(g.xs.length / 2)]!;
  h.y = g.ys[Math.floor(g.xs.length / 2)]!;
  syncBots(w, 1);
  const bots = [...w.players.values()].filter((p) => p.bot);
  expect(bots.length).toBe(5);
  const inp = (start: number) => new Map([['A', idle({ start })]]);
  stepWorld(w, inp(0), 0);
  expect(w.phase).toBe('playing'); // open world: no start press needed
  const t0 = performance.now();
  let botShots = 0;
  for (let i = 0; i < 900 * SIM_HZ - 5; i++) {
    for (const e of stepWorld(w, inp(1), DT)) if (e.type === 'shot' && e.shooterId.startsWith('bot:')) botShots++;
  }
  const ms = performance.now() - t0;
  const cash = bots.map((b) => Math.round(b.cash ?? 0));
  console.log(`perf: 900 s with 5 bots in ${ms.toFixed(0)} ms (phase ${w.phase}); bot cash ${cash.join(',')}`);
  // 6000 ms leaves room for a loaded machine (about 1.8 s idle); the shots prove the bots really played.
  expect(ms).toBeLessThan(6000);
  expect(w.phase).toBe('playing');
  expect(botShots).toBeGreaterThan(0);
}, 10_000);
