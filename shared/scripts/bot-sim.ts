/**
 * Headless bot measurement: 1 idle human + 5 bots on the real map, per seed.
 * Usage (from the repo root): npm run bot-sim -w shared -- [seeds=7,8,9] [seconds=600]
 * Prints, per seed: bot deliveries, kills, shots, cars exploded and why (who drove / what they hit), plus the totals.
 */
import { readFileSync } from 'node:fs';
import { addPlayer, createWorld, stepWorld } from '../src/sim/world';
import { syncBots } from '../src/sim/bots/population';
import { loadGameMap } from '../src/gameMap';
import { CAR_RADIUS, SIM_HZ } from '../src/constants';
import type { Car, World } from '../src/types';

const seeds = (process.argv[2] ?? '7,8,9').split(',').map(Number);
const seconds = Number(process.argv[3] ?? 600);
const DT = 1 / SIM_HZ;
const map = loadGameMap(JSON.parse(readFileSync(new URL('../data/martinez.json', import.meta.url), 'utf8')));

const who = (w: World, c: { ai: unknown; driverId: string | null }): string =>
  c.ai ? 'ai' : c.driverId ? (w.players.get(c.driverId)?.bot ? 'bot' : 'human') : 'parked';

const rows: { seed: number; exploded: number; delivered: number; killed: number; shots: number; causes: Record<string, number> }[] = [];
for (const seed of seeds) {
  const w = createWorld(map, seed);
  const h = addPlayer(w, 'A', 'A');
  const g = w.map.graph;
  h.x = g.xs[g.xs.length >> 1]!;
  h.y = g.ys[g.xs.length >> 1]!;
  syncBots(w, 1);
  const inp = (start: number) => new Map([['A', { up: false, down: false, left: false, right: false, fire: false, aim: 0, use: 0, start, take: 0 }]]);
  stepWorld(w, inp(0), 0);
  while (w.phase !== 'playing') stepWorld(w, inp(1), DT);
  const last: Record<string, string> = {};
  const row = { seed, exploded: 0, delivered: 0, killed: 0, shots: 0, causes: {} as Record<string, number> };
  for (let i = 0; i < seconds * SIM_HZ; i++) {
    const before = new Map<string, { hp: number; who: string }>();
    for (const c of w.cars.values()) before.set(c.id, { hp: c.health, who: who(w, c) });
    const events = stepWorld(w, inp(1), DT);
    for (const c of w.cars.values()) {
      const b = before.get(c.id);
      if (!b || c.health >= b.hp) continue;
      let other: Car | undefined;
      for (const o of w.cars.values()) if (o !== c && Math.hypot(o.x - c.x, o.y - c.y) < 2 * CAR_RADIUS + 1.5) other = o;
      last[c.id] = `${b.who} car hit ${other ? `car:${who(w, other)}` : 'wall'}`;
    }
    for (const e of events) {
      if (e.type === 'carExploded') {
        row.exploded++;
        const k = last[e.carId] ?? 'unknown';
        row.causes[k] = (row.causes[k] ?? 0) + 1;
      } else if (e.type === 'delivered' && e.playerId.startsWith('bot:')) row.delivered++;
      else if (e.type === 'killed') row.killed++;
      else if (e.type === 'shot' && e.shooterId.startsWith('bot:')) row.shots++;
    }
  }
  rows.push(row);
}
console.log(`seed  exploded  bot-deliveries  kills  bot-shots  (${seconds} s, 1 idle human + 5 bots)`);
for (const r of rows) console.log(`${String(r.seed).padEnd(5)} ${String(r.exploded).padEnd(9)} ${String(r.delivered).padEnd(15)} ${String(r.killed).padEnd(6)} ${String(r.shots).padEnd(10)} ${JSON.stringify(r.causes)}`);
