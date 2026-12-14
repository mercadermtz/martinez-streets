import { readFileSync } from 'node:fs';
import { beforeEach, expect, test, vi } from 'vitest';
import { loadBlocks, makeRng, type BlockIndex } from '@mg/shared';
import { Accounts, isErr } from '../src/turf/accounts';
import { BOT_GANGS, CREW_COLOURS, DAY, HOUR } from '../src/turf/config';
import { emptyWorld, type CrewRec, type WorldData } from '../src/turf/store';
import { Territory, isGang, type TurfEvent } from '../src/turf/territory';

const blocks: BlockIndex = loadBlocks(
  JSON.parse(readFileSync(new URL('../../shared/data/blocks.json', import.meta.url), 'utf8')) as Parameters<typeof loadBlocks>[0],
);
const GANG_IDS = BOT_GANGS.map((g) => g.id) as string[];

let data: WorldData;
let now: number;
const clock = { seconds: (): number => now };
let acc: Accounts;
let terr: Territory;

function fresh(seed = 1, rng?: () => number): void {
  data = emptyWorld();
  now = 0;
  acc = new Accounts(data, clock);
  terr = new Territory(blocks, data, clock, rng ?? makeRng(seed).next);
  terr.initGangs();
}
beforeEach(() => fresh());

let colourIx = 0;
function newCrew(name = `C${colourIx}`): CrewRec {
  const p = acc.register(name);
  const c = acc.createCrew(p.playerId, name, CREW_COLOURS[colourIx++ % CREW_COLOURS.length] as string);
  if (isErr(c)) throw new Error(c.error);
  return c;
}

/** Advances the fake clock by `secs` in `step`-second ticks; returns every event. */
function run(secs: number, step: number, online: Set<string> = new Set()): TurfEvent[] {
  const out: TurfEvent[] = [];
  const end = now + secs;
  while (now < end - 1e-9) {
    now = Math.min(end, now + step);
    out.push(...terr.tick(online));
  }
  return out;
}

const owned = (id: string): number[] => Object.entries(data.owners).filter(([, o]) => o === id).map(([b]) => Number(b));
const dist = (a: number, b: number): number => {
  const p = blocks.byId.get(a)!.centroid;
  const q = blocks.byId.get(b)!.centroid;
  return Math.hypot(p.x - q.x, p.y - q.y);
};
/** True when `ids` form one connected piece of the block neighbour graph. */
function connected(ids: number[]): boolean {
  const set = new Set(ids);
  const first = ids[0];
  if (first === undefined) return true;
  const seen = new Set([first]);
  const q = [first];
  while (q.length) {
    for (const n of blocks.byId.get(q.pop()!)!.neighbours) if (set.has(n) && !seen.has(n)) { seen.add(n); q.push(n); }
  }
  return seen.size === set.size;
}
/** Grows a crew's turf by taking neighbouring gang blocks (as if attacks won) up to `n` blocks. */
function grow(crew: CrewRec, n: number): void {
  while (owned(crew.id).length < n) {
    const mine = owned(crew.id);
    const next = mine.flatMap((b) => blocks.byId.get(b)!.neighbours).find((b) => isGang(terr.owner(b)));
    if (next === undefined) throw new Error('cannot grow');
    terr.setOwner(next, crew.id, 'attack');
  }
}

test('initGangs: 3 contiguous gang regions covering every block, idempotent', () => {
  expect(Object.keys(data.owners).length).toBe(blocks.blocks.length);
  for (const g of GANG_IDS) {
    const mine = owned(g);
    expect(mine.length).toBeGreaterThan(150);
    expect(connected(mine)).toBe(true);
  }
  const before = JSON.stringify(data.owners);
  terr.initGangs();
  expect(JSON.stringify(data.owners)).toBe(before);
});

test('initGangs fills only unowned blocks (a crew block stays the crew\'s)', () => {
  data = emptyWorld();
  data.owners[5] = 'c_x';
  terr = new Territory(blocks, data, clock, makeRng(3).next);
  terr.initGangs();
  expect(data.owners[5]).toBe('c_x');
  expect(Object.keys(data.owners).length).toBe(blocks.blocks.length);
  for (const [b, o] of Object.entries(data.owners)) if (b !== '5') expect(GANG_IDS).toContain(o);
});

test('starting turf: 3 adjacent gang blocks, home = first, far from other crews; only once, only for starter crews', () => {
  const changes: TurfEvent[] = [];
  terr.onChange((e) => changes.push(e));
  const a = newCrew('A');
  const ga = terr.grantStartingTurf(a.id);
  expect(ga).toHaveLength(3);
  expect(connected(ga)).toBe(true);
  expect(a.home).toBe(ga[0]);
  for (const b of ga) expect(terr.owner(b)).toBe(a.id);
  expect(changes.filter((e) => e.type === 'owner')).toHaveLength(3);
  for (const e of changes) if (e.type === 'owner') expect(GANG_IDS).toContain(e.from);
  expect(terr.grantStartingTurf(a.id)).toEqual([]); // second call: nothing
  for (const name of ['B', 'C', 'D']) {
    const c = newCrew(name);
    const g = terr.grantStartingTurf(c.id);
    expect(g).toHaveLength(3);
    for (const other of data.crews) {
      if (other.id === c.id) continue;
      for (const x of g) for (const y of owned(other.id)) expect(dist(x, y)).toBeGreaterThanOrEqual(600);
    }
  }
  // a player's second crew is not a starter: no turf
  const p = data.players.find((pl) => pl.name === 'A')!;
  acc.leaveCrew(p.id);
  now += 8 * DAY;
  const again = acc.createCrew(p.id, 'A2', CREW_COLOURS[7] as string);
  if (isErr(again)) throw new Error(again.error);
  expect(again.starter).toBe(false);
  expect(terr.grantStartingTurf(again.id)).toEqual([]);
});

test('income: $20 per owned block per turf hour, exactly, whatever the tick size', () => {
  const a = newCrew('A');
  terr.grantStartingTurf(a.id);
  const online = new Set([a.id]);
  const ev = run(HOUR, 7.3, online);
  expect(a.bank).toBe(60);
  const paid = ev.filter((e) => e.type === 'income').reduce((s, e) => s + (e.type === 'income' ? e.amount : 0), 0);
  expect(paid).toBe(60);
  run(HOUR / 2, 1, online);
  expect(a.bank).toBe(90);
  grow(a, 5);
  run(HOUR, 3600, online); // one big step
  expect(a.bank).toBe(190);
});

test('offline 3 h: about 3 raids on border blocks, never the home block; online crews are never raided', () => {
  const a = newCrew('A');
  terr.grantStartingTurf(a.id);
  grow(a, 10);
  const b = newCrew('B');
  terr.grantStartingTurf(b.id);
  grow(b, 10);
  run(3 * HOUR, 5, new Set([b.id]));
  const ra = data.raids.filter((r) => r.crewId === a.id);
  expect(ra.length).toBeGreaterThanOrEqual(2);
  expect(ra.length).toBeLessThanOrEqual(4);
  expect(data.raids.filter((r) => r.crewId === b.id)).toHaveLength(0);
  for (const r of ra) {
    expect(r.blockId).not.toBe(a.home);
    expect(GANG_IDS).toContain(r.gang);
  }
  expect(terr.owner(a.home!)).toBe(a.id);
});

test('raids: at most 2 blocks lost per 24 h, the home block is never taken, even over days', () => {
  fresh(7, () => 0.01); // every raid would win
  const a = newCrew('A');
  terr.grantStartingTurf(a.id);
  grow(a, 12);
  run(3 * DAY, 60);
  const lost = data.raids.filter((r) => r.crewId === a.id && r.won).map((r) => r.at);
  expect(lost.length).toBeGreaterThan(0);
  for (const t of lost) expect(lost.filter((u) => u > t - DAY && u <= t).length).toBeLessThanOrEqual(2);
  expect(terr.owner(a.home!)).toBe(a.id);
  for (const r of data.raids) expect(r.blockId).not.toBe(a.home);
});

test('raid odds: 35 % minus 10 % per active hired defender, min 5 %; an expired hire does not count', () => {
  const a = newCrew('A');
  const g = terr.grantStartingTurf(a.id);
  const blk = g[1]!;
  expect(terr.raidWinChance(blk)).toBeCloseTo(0.35);
  data.hires.push({ crewId: a.id, blockId: blk, until: now + DAY });
  expect(terr.raidWinChance(blk)).toBeCloseTo(0.25);
  for (let i = 0; i < 4; i++) data.hires.push({ crewId: a.id, blockId: blk, until: now + DAY });
  expect(terr.raidWinChance(blk)).toBeCloseTo(0.05);
  data.hires = [{ crewId: a.id, blockId: blk, until: now - 1 }];
  expect(terr.raidWinChance(blk)).toBeCloseTo(0.35);
});

test('a hired defender turns a raid the gang would have won into a defence (seeded rng)', () => {
  const outcome = (hire: boolean): boolean => {
    fresh(1, () => 0.3); // 0.3 < 35 % wins; 0.3 >= 25 % loses
    const a = newCrew('A');
    const g = terr.grantStartingTurf(a.id);
    if (hire) for (const b of g) data.hires.push({ crewId: a.id, blockId: b, until: DAY });
    run(80 * 60, 10);
    const r = data.raids.filter((x) => x.crewId === a.id);
    expect(r).toHaveLength(1);
    return r[0]!.won;
  };
  expect(outcome(false)).toBe(true);
  expect(outcome(true)).toBe(false);
});

test('protection: neighbour rule, re-entry with 0 blocks, 24 h new-crew immunity vs crews, home immune to gangs', () => {
  const a = newCrew('A');
  const ga = terr.grantStartingTurf(a.id);
  const b = newCrew('B');
  terr.grantStartingTurf(b.id);
  // B with turf far away cannot attack A's blocks (not neighbours) nor a far gang block
  const bBlocks = owned(b.id);
  const nb = bBlocks.flatMap((x) => blocks.byId.get(x)!.neighbours).find((x) => isGang(terr.owner(x)))!;
  expect(terr.isAttackable(nb, b.id)).toBe(true);
  const far = blocks.blocks.find((x) => isGang(terr.owner(x.id)) && !bBlocks.some((y) => blocks.byId.get(y)!.neighbours.includes(x.id)))!;
  expect(terr.isAttackable(far.id, b.id)).toBe(false);
  expect(terr.isAttackable(bBlocks[0]!, b.id)).toBe(false); // own block
  // move B next to A: give B a block neighbouring A
  const nextToA = ga.flatMap((x) => blocks.byId.get(x)!.neighbours).find((x) => isGang(terr.owner(x)))!;
  terr.setOwner(nextToA, b.id, 'attack');
  const target = ga.find((x) => blocks.byId.get(x)!.neighbours.includes(nextToA))!;
  expect(terr.isAttackable(target, b.id)).toBe(false); // A is protected for 24 h
  now = DAY + 1;
  expect(terr.isAttackable(target, b.id)).toBe(true);
  // gangs never take the home block, but may take other A blocks next to them
  const homeGang = blocks.byId.get(a.home!)!.neighbours.map((x) => terr.owner(x)).find(isGang);
  if (homeGang) expect(terr.isAttackable(a.home!, homeGang)).toBe(false);
  // a crew with 0 blocks may attack any gang block, but not a crew block
  const c = newCrew('C');
  expect(owned(c.id)).toHaveLength(0);
  const anyGang = blocks.blocks.find((x) => isGang(terr.owner(x.id)))!;
  expect(terr.isAttackable(anyGang.id, c.id)).toBe(true);
  expect(terr.isAttackable(ga[1]!, c.id)).toBe(false);
});

test('gang shuffle: about every 600 s a gang border block changes hands between gangs only', () => {
  const a = newCrew('A');
  terr.grantStartingTurf(a.id);
  const mine = owned(a.id);
  let adjacentAtFlip = 0;
  terr.onChange((e) => {
    if (e.type === 'owner' && blocks.byId.get(e.blockId)!.neighbours.some((n) => terr.owner(n) === e.to)) adjacentAtFlip++;
  });
  const ev = run(6000, 5, new Set([a.id]));
  const flips = ev.filter((e) => e.type === 'owner');
  expect(flips.length).toBeGreaterThanOrEqual(8);
  expect(flips.length).toBeLessThanOrEqual(12);
  for (const e of flips) {
    if (e.type !== 'owner') continue;
    expect(e.cause).toBe('shuffle');
    expect(GANG_IDS).toContain(e.from);
    expect(GANG_IDS).toContain(e.to);
    expect(e.from).not.toBe(e.to);
  }
  expect(adjacentAtFlip).toBe(flips.length); // the winner always held a neighbouring block
  expect(owned(a.id).sort()).toEqual(mine.sort());
});

test('a dormant crew\'s blocks revert to the nearest bot gang, one at a time, over 48 h', () => {
  const a = newCrew('A');
  terr.grantStartingTurf(a.id);
  grow(a, 4);
  const p = data.players.find((pl) => pl.name === 'A')!;
  acc.leaveCrew(p.id);
  const ev = run(47.9 * HOUR, 60);
  const reverts = ev.filter((e) => e.type === 'owner' && e.cause === 'dormant');
  expect(reverts).toHaveLength(3); // at 12, 24, 36 h; the 4th at 48 h
  expect(owned(a.id)).toHaveLength(1);
  const last = owned(a.id)[0]!;
  // the nearest gang: owner of the closest gang block by centroid
  let best = Infinity;
  let gang = '';
  for (const [b, o] of Object.entries(data.owners)) {
    if (!isGang(o)) continue;
    const d = dist(Number(b), last);
    if (d < best) { best = d; gang = o; }
  }
  run(0.2 * HOUR, 60);
  expect(owned(a.id)).toHaveLength(0);
  expect(terr.owner(last)).toBe(gang);
});

test('away summary: blocks lost, won and defended plus income while the player was offline; consumed on read', () => {
  fresh(5, () => 0.3);
  const a = newCrew('A');
  terr.grantStartingTurf(a.id);
  grow(a, 6);
  const pa = data.players.find((pl) => pl.name === 'A')!;
  terr.playerLeft(pa.id);
  const nb = owned(a.id).flatMap((x) => blocks.byId.get(x)!.neighbours).find((x) => isGang(terr.owner(x)))!;
  terr.setOwner(nb, a.id, 'attack'); // a teammate won a block
  run(3 * HOUR, 10);
  const s = terr.awaySummary(pa.id);
  expect(s.won).toContain(nb);
  expect(s.lost.length).toBeGreaterThan(0); // rng 0.3 < 35 %: raids win
  expect(s.income).toBeGreaterThan(300);
  expect(s.since).toBe(0);
  const raided = data.raids.filter((r) => r.crewId === a.id && r.won).map((r) => r.blockId);
  expect(s.lost.sort()).toEqual(raided.sort());
  const again = terr.awaySummary(pa.id);
  expect(again.lost).toEqual([]);
  expect(again.income).toBe(0);
  // defended
  fresh(5, () => 0.9);
  const b = newCrew('B');
  terr.grantStartingTurf(b.id);
  const pb = data.players.find((pl) => pl.name === 'B')!;
  terr.playerLeft(pb.id);
  run(2 * HOUR, 10);
  expect(terr.awaySummary(pb.id).defended.length).toBeGreaterThan(0);
});

test('timers and territory state survive a JSON round trip of the world data', () => {
  const a = newCrew('A');
  terr.grantStartingTurf(a.id);
  grow(a, 6);
  run(HOUR, 10);
  const copy = JSON.parse(JSON.stringify(data)) as WorldData;
  const t2 = new Territory(blocks, copy, clock, makeRng(9).next);
  t2.initGangs();
  expect(copy.owners).toEqual(data.owners);
  expect(copy.nextRaid[a.id]).toBe(data.nextRaid[a.id]);
  expect(copy.nextShuffle).toBe(data.nextShuffle);
  const cb = vi.fn();
  t2.onChange(cb);
  now += 2 * HOUR;
  t2.tick(new Set());
  expect(copy.crews[0]!.bank).toBeGreaterThan(a.bank);
});

test('at the 2-losses-per-24 h cap a raid is skipped (rescheduled), not logged as a defence', () => {
  fresh(7, () => 0.01); // every raid would win
  const a = newCrew('A');
  terr.grantStartingTurf(a.id);
  grow(a, 12);
  const pa = data.players.find((pl) => pl.name === 'A')!;
  terr.playerLeft(pa.id);
  run(DAY - HOUR, 60);
  const mine = data.raids.filter((r) => r.crewId === a.id);
  expect(mine.filter((r) => r.won)).toHaveLength(2);
  expect(mine.filter((r) => !r.won)).toHaveLength(0);
  expect(mine).toHaveLength(2);
  const s = terr.awaySummary(pa.id);
  expect(s.defended).toEqual([]);
  expect(s.defendedCount).toBe(0);
  expect(s.lostCount).toBe(2);
});

test('away records keep counts plus only the last 10 block ids per category', () => {
  const a = newCrew('A');
  terr.grantStartingTurf(a.id);
  const pa = data.players.find((pl) => pl.name === 'A')!;
  terr.playerLeft(pa.id);
  for (let i = 0; i < 15; i++) grow(a, 4 + i); // 15 blocks won by teammates
  const s = terr.awaySummary(pa.id);
  expect(s.wonCount).toBe(15);
  expect(s.won).toHaveLength(10);
  expect(s.won.every((b) => terr.owner(b) === a.id)).toBe(true);
  expect(s.lostCount).toBe(0);
});

test('backfill: eligible crews without turf (older world data) get their starting turf once', () => {
  const a = newCrew('A'); // starter, no turf yet (as written by Task 3)
  const b = newCrew('B');
  terr.grantStartingTurf(b.id);
  const p = data.players.find((pl) => pl.name === 'B')!;
  const c = newCrew('C');
  acc.leaveCrew(data.players.find((pl) => pl.name === 'C')!.id); // dormant: not eligible
  expect(terr.backfillStartingTurf()).toEqual([a.id]);
  expect(owned(a.id)).toHaveLength(3);
  expect(owned(b.id)).toHaveLength(3);
  expect(owned(c.id)).toHaveLength(0);
  expect(terr.backfillStartingTurf()).toEqual([]);
  expect(p.crewId).toBe(b.id);
});
