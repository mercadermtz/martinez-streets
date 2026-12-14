import { existsSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { TurfClock } from '../src/turf/clock';
import { WorldStore, emptyWorld, type WorldData } from '../src/turf/store';

let dir: string;
let file: string;
const quiet = { log: () => {} };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mg-world-'));
  file = join(dir, 'world.json');
});

function world(clock: number): WorldData {
  const w = emptyWorld();
  w.clock = clock;
  return w;
}

test('the clock accumulates only while it runs and resumes from a loaded value', () => {
  let t = 1000;
  const c = new TurfClock(() => t);
  expect(c.seconds()).toBe(0);
  t += 2500;
  expect(c.seconds()).toBeCloseTo(2.5);
  c.tick();
  t += 500;
  c.tick();
  expect(c.seconds()).toBeCloseTo(3);
  const saved = c.seconds();
  // a restart: a new process (its own clock) resumes from the persisted total, not wall time
  t += 10 * 3600 * 1000; // server was off for 10 h
  const c2 = new TurfClock(() => t);
  c2.load(saved);
  expect(c2.seconds()).toBeCloseTo(3);
  t += 1000;
  expect(c2.seconds()).toBeCloseTo(4);
});

test('the clock survives a save/load round trip through the world file', () => {
  let t = 0;
  const c = new TurfClock(() => t);
  for (let i = 0; i < 42; i++) { t += 1000; c.tick(); } // ticked like the room's 1 s timer
  const s = new WorldStore(file, quiet);
  s.save(world(c.seconds()));
  s.flush();
  const c2 = new TurfClock(() => t);
  c2.load(new WorldStore(file, quiet).load().clock);
  expect(c2.seconds()).toBeCloseTo(42);
});

test('no file at all: a fresh empty world, and the store says so loudly', () => {
  const log = vi.fn();
  const w = new WorldStore(file, { log }).load();
  expect(w).toEqual(emptyWorld());
  expect(log).toHaveBeenCalled();
});

test('save writes atomically and keeps the previous copy as .bak', () => {
  const s = new WorldStore(file, quiet);
  s.save(world(1));
  s.flush();
  s.save(world(2));
  s.flush();
  expect((JSON.parse(readFileSync(file, 'utf8')) as WorldData).clock).toBe(2);
  expect((JSON.parse(readFileSync(`${file}.bak`, 'utf8')) as WorldData).clock).toBe(1);
  expect(existsSync(`${file}.tmp`)).toBe(false);
});

test('a crash between the temp write and the rename leaves the old file intact', () => {
  const s = new WorldStore(file, quiet);
  s.save(world(7));
  s.flush();
  const crashing = new WorldStore(file, { ...quiet, fs: { rename: () => { throw new Error('killed'); } } });
  expect(() => { crashing.save(world(8)); crashing.flush(); }).toThrow('killed');
  expect((JSON.parse(readFileSync(file, 'utf8')) as WorldData).clock).toBe(7);
  // the leftover temp file is ignored on the next start
  expect(new WorldStore(file, quiet).load().clock).toBe(7);
});

test('a half-written main file falls back to .bak, loudly', () => {
  const s = new WorldStore(file, quiet);
  s.save(world(1));
  s.flush();
  s.save(world(2));
  s.flush();
  writeFileSync(file, '{"version":1,"clock":');
  const log = vi.fn();
  expect(new WorldStore(file, { log }).load().clock).toBe(1);
  expect(log.mock.calls.join(' ')).toMatch(/bak/);
});

test('a main file that parses but is not a world also falls back to .bak', () => {
  const s = new WorldStore(file, quiet);
  s.save(world(1));
  s.flush();
  s.save(world(2));
  s.flush();
  writeFileSync(file, '{"hello":1}');
  expect(new WorldStore(file, quiet).load().clock).toBe(1);
});

test('main missing but .bak present (crash mid-rotation) loads .bak', () => {
  const s = new WorldStore(file, quiet);
  s.save(world(5));
  s.flush();
  s.save(world(6));
  s.flush();
  renameSync(file, join(dir, 'gone.json'));
  expect(new WorldStore(file, quiet).load().clock).toBe(5);
});

test('both files corrupt: load throws instead of starting an empty world', () => {
  writeFileSync(file, 'garbage');
  writeFileSync(`${file}.bak`, 'more garbage');
  expect(() => new WorldStore(file, quiet).load()).toThrow(/world file/i);
});

test('saves are debounced to at most one write per interval; flush writes the latest', () => {
  let t = 0;
  const writes: string[] = [];
  const s = new WorldStore(file, {
    ...quiet,
    now: () => t,
    minIntervalMs: 5000,
    fs: { writeFile: (p: string, d: string) => { writes.push(d); writeFileSync(p, d); } },
  });
  s.save(world(1)); // first save writes at once
  expect(writes.length).toBe(1);
  t = 1000;
  s.save(world(2));
  t = 2000;
  s.save(world(3));
  expect(writes.length).toBe(1);
  s.flush();
  expect(writes.length).toBe(2);
  expect((JSON.parse(writes[1]!) as WorldData).clock).toBe(3);
  s.flush(); // nothing pending: no write
  expect(writes.length).toBe(2);
  t = 9000;
  s.save(world(4)); // interval elapsed: writes at once
  expect(writes.length).toBe(3);
});

test('a debounced save is written by its timer', async () => {
  const s = new WorldStore(file, { ...quiet, minIntervalMs: 50 });
  s.save(world(1));
  s.save(world(2));
  expect((JSON.parse(readFileSync(file, 'utf8')) as WorldData).clock).toBe(1);
  await new Promise((r) => setTimeout(r, 120));
  expect((JSON.parse(readFileSync(file, 'utf8')) as WorldData).clock).toBe(2);
  s.flush();
});

test('the directory is created when missing', () => {
  const deep = join(dir, 'a', 'b', 'world.json');
  const s = new WorldStore(deep, quiet);
  s.save(world(3));
  s.flush();
  expect(new WorldStore(deep, quiet).load().clock).toBe(3);
});

test('a single clock advance counts at most 5 s (a Mac sleep is not server time)', () => {
  let t = 0;
  const c = new TurfClock(() => t);
  t += 3000;
  c.tick();
  expect(c.seconds()).toBeCloseTo(3);
  t += 8 * 3600 * 1000; // the laptop slept 8 h with the process alive
  expect(c.seconds()).toBeCloseTo(8);
  c.tick();
  expect(c.seconds()).toBeCloseTo(8);
  t += 1000;
  c.tick();
  expect(c.seconds()).toBeCloseTo(9);
});

test('a world file written by a newer build throws, even when .bak is fine', () => {
  const s = new WorldStore(file, quiet);
  s.save(world(1));
  s.flush();
  s.save(world(2));
  s.flush(); // .bak = clock 1
  writeFileSync(file, JSON.stringify({ ...world(3), version: 2 }));
  expect(() => new WorldStore(file, quiet).load()).toThrow(/newer build/);
});

test('load migrates a version-1 file with missing fields to the current shape', () => {
  writeFileSync(file, JSON.stringify({
    version: 1, clock: 77,
    players: [{ id: 'p_1', name: 'Ana', codeHash: 'h', crewId: 'c_1', created: 0 }],
    crews: [{ id: 'c_1', name: 'X', colour: '#e53935', members: ['p_1'], bank: 5, created: 0, invite: 'ABCDEF', founder: 'p_1' }],
  }));
  const w = new WorldStore(file, quiet).load();
  expect(w.clock).toBe(77);
  expect(w.owners).toEqual({});
  expect(w.raids).toEqual([]);
  expect(w.hires).toEqual([]);
  expect(w.away).toEqual({});
  expect(w.nextRaid).toEqual({});
  expect(w.decayNext).toEqual({});
  expect(w.incomeAcc).toEqual({});
  expect(w.nextShuffle).toBeNull();
  expect(w.turfAt).toBe(77);
  expect(w.players[0]!.crewCreatedAt).toBeNull();
  const c = w.crews[0]!;
  expect(c).toMatchObject({ starter: false, protectedUntil: 0, dormantSince: null, home: null, bank: 5 });
});

test('an immediate save that fails is logged, not thrown; flush still throws', () => {
  const log = vi.fn();
  const s = new WorldStore(file, { log, fs: { writeFile: () => { throw new Error('disk full'); } } });
  expect(() => s.save(world(1))).not.toThrow();
  expect(log).toHaveBeenCalledWith(expect.stringContaining('disk full'));
  expect(() => s.flush()).toThrow(/disk full/);
});

test('migrate bounds old away records: counts filled from the arrays, only the last 10 ids kept', () => {
  writeFileSync(file, JSON.stringify({
    version: 1, clock: 5, players: [], crews: [],
    away: { p_1: { since: 1, lost: Array.from({ length: 14 }, (_, i) => i), won: [7], defended: [], income: 40 } },
  }));
  const a = new WorldStore(file, quiet).load().away.p_1!;
  expect(a.lost).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  expect(a).toMatchObject({ lostCount: 14, wonCount: 1, defendedCount: 0, income: 40, since: 1 });
});

test('migrate fills lastSeen (the world clock), prevCrewId and the blocks fingerprint', () => {
  writeFileSync(file, JSON.stringify({
    version: 1, clock: 90,
    players: [{ id: 'p_1', name: 'Ana', codeHash: 'h', crewId: null, created: 3 }],
    crews: [],
  }));
  const w = new WorldStore(file, quiet).load();
  expect(w.players[0]).toMatchObject({ lastSeen: 90, prevCrewId: null });
  expect(w.blocksHash).toBeNull();
  expect(w.blockCentroids).toBeNull();
});
