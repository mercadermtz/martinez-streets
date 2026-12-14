import { createServer } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { boot, type ColyseusTestServer } from '@colyseus/testing';
import config from '@colyseus/tools';
import { GANG_DEFENDERS, GANG_DEFENDER_RESPAWN_S, damagePlayer, nearestNode, nodePos, zoneAt, type GameEvent } from '@mg/shared';
import { CityRoom, RateLimiter, cleanName, clientIp, parseInput } from '../src/CityRoom';
import { CityState } from '../src/schema';
import { CREW_COLOURS } from '../src/turf/config';
import type { CrewRec, WorldData } from '../src/turf/store';

let colyseus: ColyseusTestServer;

/** A free TCP port, so the suite never collides with a running dev server. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, () => {
      const addr = srv.address();
      srv.close(() => resolve(typeof addr === 'object' && addr ? addr.port : 0));
    });
  });
}

let worldFile = '';
beforeAll(async () => {
  worldFile = join(mkdtempSync(join(tmpdir(), 'mg-room-')), 'world.json');
  process.env.MG_WORLD_FILE = worldFile;
  colyseus = await boot(config({ initializeGameServer: (gs) => { gs.define('city', CityRoom); } }), await freePort());
}, 30_000);
afterAll(async () => { await colyseus.shutdown(); });
beforeEach(async () => {
  await colyseus.cleanup();
  rmSync(worldFile, { force: true });
  rmSync(`${worldFile}.bak`, { force: true });
});

let colourN = 0;
/** Puts a player on an open road node: crew spawns sit in walled-in blocks, which blocks shots and punches. */
function onOpenRoad(cr: CityRoom, id: string): void {
  const p = cr.world.players.get(id)!;
  const g = cr.world.map.graph;
  const at = nodePos(g, nearestNode(g, { x: 0, y: 0 }));
  p.x = at.x;
  p.y = at.y;
}

/** Joins by name, then creates a one-member crew so the player has an avatar (crewless clients are lobby-only). */
type TestRoom = Awaited<ReturnType<typeof colyseus.createRoom<CityState>>>;
async function joinCrewed(room: TestRoom, name: string, opts: Record<string, unknown> = {}) {
  const c = await colyseus.connectTo<CityState>(room, { name, ...opts });
  const got = c.waitForMessage('crew');
  c.send('crew:create', { name: `Banda ${name}`, colour: CREW_COLOURS[colourN++ % CREW_COLOURS.length] });
  await got;
  return c;
}

/** Polls until `cond` holds (patches are only sent when state changes, so waitForNextPatch can hang). */
async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  let seq = 0;
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('until: timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

type Welcome = { playerId: string; code?: string; crew: CrewRec | null };
/** The welcome for a client (asks again with 'hello' in case the join-time one arrived before the handler). */
async function welcome(c: { waitForMessage(t: string): Promise<unknown>; send(t: string, m?: unknown): void }): Promise<Welcome> {
  const got = c.waitForMessage('welcome');
  c.send('hello');
  return (await got) as Welcome;
}

const idle = { up: false, down: false, left: false, right: false, fire: false, aim: 0, use: 0, start: 0, take: 0 };

test('two clients see each other', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await joinCrewed(room, 'Ana');
  const b = await joinCrewed(room, 'Beto');
  await until(() => a.state.players?.size === 6 && b.state.players?.size === 6);
  expect(a.state.players.size).toBe(6);
  expect(b.state.players.size).toBe(6);
  expect(b.state.players.get(a.sessionId)?.name).toBe('Ana');
  expect(a.state.cars.size).toBeGreaterThan(0);
});

test('fifth client is rejected', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  for (let i = 0; i < 4; i++) await colyseus.connectTo(room, { name: `P${i}` });
  await expect(colyseus.connectTo(room, { name: 'P5' })).rejects.toBeTruthy();
});

test('input moves the player', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await joinCrewed(room, 'Ana');
  await until(() => a.state.players?.has(a.sessionId) === true);
  const p0 = a.state.players.get(a.sessionId)!;
  const x0 = p0.x;
  const y0 = p0.y;
  let seq = 0;
  const moved = (): boolean => { const p = a.state.players.get(a.sessionId)!; return Math.hypot(p.x - x0, p.y - y0) > 0.5; };
  // A crew spawn may sit against a wall: try each direction until one is open.
  for (const dir of ['right', 'left', 'up', 'down'] as const) {
    const t0 = Date.now();
    while (Date.now() - t0 < 400) {
      a.send('input', { ...idle, [dir]: true, seq: ++seq });
      await new Promise((r) => setTimeout(r, 33));
    }
    try { await until(moved, 300); break; } catch { /* next direction */ }
  }
  expect(moved()).toBe(true);
});

test('leaving while driving leaves the car parked and broadcasts exited', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await joinCrewed(room, 'Ana');
  const b = await joinCrewed(room, 'Beto');
  await until(() => b.state.players?.size === 6);
  a.onMessage('events', () => {});
  const cr = room as unknown as CityRoom;
  const car = cr.world.cars.values().next().value!;
  const p = cr.world.players.get(a.sessionId)!;
  p.x = car.x; p.y = car.y;
  a.send('input', { ...idle, use: 0, seq: 1 });
  await room.waitForNextSimulationTick();
  a.send('input', { ...idle, use: 1, seq: 2 });
  const evs: { type: string; carId?: string; playerId?: string }[] = [];
  b.onMessage('events', (ev: typeof evs) => { evs.push(...ev); });
  await room.waitForNextSimulationTick();
  await room.waitForNextSimulationTick();
  expect(cr.world.cars.get(car.id)?.driverId).toBe(a.sessionId);
  await until(() => evs.some((e) => e.type === 'entered' && e.carId === car.id));
  const cx = car.x;
  await a.leave();
  await until(() => evs.some((e) => e.type === 'exited' && e.carId === car.id && e.playerId === a.sessionId));
  await until(() => !b.state.players.has(a.sessionId) && b.state.cars.get(car.id)?.driverId === '');
  const cs = b.state.cars.get(car.id)!;
  expect(cs.driverId).toBe('');
  expect(cs.x).toBeCloseTo(cx, 1);
  expect(b.state.players.has(a.sessionId)).toBe(false);
});

test('a second city room cannot be created', async () => {
  await colyseus.createRoom<CityState>('city', {});
  await expect(colyseus.createRoom<CityState>('city', {})).rejects.toBeTruthy();
});

test('cleanName drops control/format characters and caps the raw input before normalising', () => {
  expect(cleanName('\u202EAna\u200B\u0007')).toBe('Ana');
  expect(cleanName('\u200B\u200D')).toBe('Jugador');
  expect(cleanName(`Ana${' '.repeat(70)}`)).toBe('Jugador'); // raw > 64
  expect(cleanName(`Ana${' '.repeat(50)}`)).toBe('Ana');
  expect(cleanName('Ana\tLu')).toBe('Ana Lu');
});

test('cleanName trims, caps at 16, defaults to Jugador', () => {
  expect(cleanName('  Ana  ')).toBe('Ana');
  expect(cleanName('x'.repeat(30))).toBe('x'.repeat(16));
  expect(cleanName('   ')).toBe('Jugador');
  expect(cleanName(42)).toBe('Jugador');
  expect(cleanName('Tito (bot)')).toBe('Tito');
  expect(cleanName('Tito (BOT) ')).toBe('Tito');
  expect(cleanName('(bot)')).toBe('Jugador');
  expect(cleanName('Bot Boy')).toBe('Bot Boy');
});

test('parseInput coerces booleans, sanitizes aim, rejects bad counters and seq', () => {
  expect(parseInput({ up: 1, down: 'yes', left: true, right: false, fire: true, aim: Infinity, use: 2, start: 0, take: 3, seq: 9 }))
    .toEqual({ input: { up: false, down: false, left: true, right: false, fire: true, aim: 0, use: 2, start: 0, take: 3 }, seq: 9 });
  expect(parseInput({ ...idle, take: -1, seq: 1 })).toBeNull();
  expect(parseInput({ ...idle, take: 0.5, seq: 1 })).toBeNull();
  expect(parseInput({ ...idle, take: '1', seq: 1 })).toBeNull();
  const { take: _t, ...noTake } = idle;
  expect(parseInput({ ...noTake, seq: 1 })).toEqual({ input: noTake, seq: 1 }); // take is optional
  expect(parseInput({ ...noTake, take: null, seq: 1 })).toBeNull();
  expect(parseInput({ ...idle, aim: 1.5, seq: 0 })?.input.aim).toBe(1.5);
  expect(parseInput({ ...idle, use: -1, seq: 1 })).toBeNull();
  expect(parseInput({ ...idle, use: 1.5, seq: 1 })).toBeNull();
  expect(parseInput({ ...idle, start: NaN, seq: 1 })).toBeNull();
  expect(parseInput({ ...idle, use: '3', seq: 1 })).toBeNull();
  expect(parseInput({ ...idle })).toBeNull(); // seq missing
  expect(parseInput({ ...idle, seq: -1 })).toBeNull();
  expect(parseInput({ ...idle, seq: 2.5 })).toBeNull();
  expect(parseInput({ ...idle, seq: Infinity })).toBeNull();
  expect(parseInput(null)).toBeNull();
  expect(parseInput('x')).toBeNull();
});

test('the server acks the seq of the latest input it applied', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await joinCrewed(room, 'Ana');
  await until(() => a.state.players?.has(a.sessionId) === true);
  expect(a.state.players.get(a.sessionId)!.ackSeq).toBe(0);
  a.send('input', { ...idle, right: true, seq: 41 });
  await until(() => a.state.players.get(a.sessionId)!.ackSeq === 41);
  a.send('input', { ...idle, seq: 42.5 }); // invalid: dropped, ack unchanged
  a.send('input', { ...idle, seq: 43 });
  await until(() => a.state.players.get(a.sessionId)!.ackSeq === 43);
});

test('a delivery offer appears on the client state during playing', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await joinCrewed(room, 'Ana');
  await until(() => a.state.players?.has(a.sessionId) === true);
  const cr = room as unknown as CityRoom;
  cr.world.phase = 'playing';
  cr.world.phaseT = 900;
  await until(() => a.state.phase === 'playing' && a.state.players.get(a.sessionId)!.hasOffer, 8000); // a starved box can delay the first ticks
  const ps = a.state.players.get(a.sessionId)!;
  expect(ps.offerPayout).toBeGreaterThanOrEqual(100);
  expect(ps.offerPickupName).not.toBe('');
  expect(ps.offerDropName).not.toBe('');
  expect(ps.offerTimeLimit).toBeGreaterThan(0);
});

test('pickups, respawn timer and car burning reach the client state', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await joinCrewed(room, 'Ana');
  await until(() => a.state.players?.has(a.sessionId) === true);
  const cr = room as unknown as CityRoom;
  await until(() => a.state.pickups.size > 0);
  expect(a.state.pickups.size).toBe(cr.world.pickups.size);
  // Roaming bots (and the spawn point) can collect a pickup before we look: ask for any that is still up.
  expect([...a.state.pickups.values()].some((k) => k.available)).toBe(true);
  cr.world.phase = 'playing';
  cr.world.phaseT = 900;
  const wp = cr.world.players.get(a.sessionId)!;
  wp.health = 1;
  const car = [...cr.world.cars.values()][0]!;
  car.health = 0.5;
  // a hard hit on both: kill the player, burn the car
  const { damagePlayer, damageCar } = await import('@mg/shared');
  damagePlayer(cr.world, a.sessionId, 5, null, 'explosion');
  damageCar(cr.world, car, 5);
  await until(() => a.state.players.get(a.sessionId)!.alive === false && a.state.cars.get(car.id)!.burning === true);
  expect(a.state.players.get(a.sessionId)!.respawnT).toBeGreaterThan(0);
});

test('an unexpected drop keeps the player (idle) for the grace period; reconnecting restores id and cash', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await joinCrewed(room, 'Ana');
  await until(() => a.state.players?.has(a.sessionId) === true);
  const cr = room as unknown as CityRoom;
  const id = a.sessionId;
  cr.world.players.get(id)!.cash = 250;
  a.send('input', { ...idle, right: true, seq: 1 });
  await until(() => cr.world.inputs.get(id)?.right === true);
  const token = a.reconnectionToken;
  a.leave(false); // connection lost, not a consented leave
  await until(() => room.clients.length === 0);
  await room.waitForNextSimulationTick();
  expect(cr.world.players.has(id)).toBe(true);
  expect(cr.world.inputs.get(id)?.right).toBe(false); // idle while away
  const b = await colyseus.sdk.reconnect<CityState>(token);
  expect(b.sessionId).toBe(id);
  await until(() => b.state.players?.get(id)?.cash === 250);
  expect(cr.world.players.size).toBe(6);
  b.send('input', { ...idle, right: true, seq: 2 });
  await until(() => cr.world.inputs.get(id)?.right === true);
});

test('after the grace expires the player is removed', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  cr.reconnectSeconds = 0.2;
  const a = await joinCrewed(room, 'Ana');
  await until(() => a.state.players?.has(a.sessionId) === true);
  a.leave(false);
  await until(() => !cr.world.players.has(a.sessionId), 3000);
  expect(cr.world.players.size).toBe(6);
});

test('a short click (fire down and up between two ticks) still fires once', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await joinCrewed(room, 'Ana');
  await until(() => a.state.players?.has(a.sessionId) === true);
  const cr = room as unknown as CityRoom;
  cr.world.phase = 'playing';
  cr.world.phaseT = 900;
  const me = cr.world.players.get(a.sessionId)!;
  onOpenRoad(cr, a.sessionId);
  me.hasPistol = false; // players now start armed; this test is about the fist
  me.ammo = 0;
  // Only Ana's own punches: roaming bots punch each other and broadcast the same event type.
  const punches: unknown[] = [];
  a.onMessage('events', (ev: { type: string; attackerId?: string }[]) => { for (const e of ev) if (e.type === 'punch' && e.attackerId === a.sessionId) punches.push(e); });
  a.send('input', { ...idle, seq: 1 });
  await room.waitForNextSimulationTick();
  await room.waitForNextSimulationTick();
  a.send('input', { ...idle, fire: true, seq: 2 });
  a.send('input', { ...idle, fire: false, seq: 3 });
  await until(() => cr.world.players.get(a.sessionId) !== undefined && a.state.players.get(a.sessionId)!.ackSeq === 3);
  await room.waitForNextSimulationTick();
  await new Promise((r) => setTimeout(r, 100));
  expect(punches.length).toBe(1);
});

test('empty world: the sim sleeps (bots stay put) while Territory still accrues income; a join resumes the sim', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const a = await joinCrewed(room, 'Ana');
  await until(() => a.state.players?.has(a.sessionId) === true);
  const crew = cr.data.crews[0]!;
  const blocks = cr.territory.blocksOf(crew.id).length;
  expect(blocks).toBeGreaterThan(0);
  await a.leave(); // consented: the avatar goes at once
  await until(() => ![...cr.world.players.values()].some((p) => !p.bot));
  const bots = () => [...cr.world.players.values()].map((p) => `${p.id}:${p.x.toFixed(3)},${p.y.toFixed(3)}`).sort().join('|');
  const t0 = cr.world.time;
  const before = bots();
  const bank0 = crew.bank;
  // Fake clock: one hour of turf time passes with nobody online.
  cr.turfClock.advance(3600);
  cr.turfTick();
  await new Promise((r) => setTimeout(r, 400)); // a dozen sim ticks
  expect(cr.world.time).toBe(t0);
  expect(bots()).toBe(before);
  expect(crew.bank).toBeGreaterThan(bank0); // income kept accruing
  // A human joining wakes the sim.
  const b = await joinCrewed(room, 'Beto');
  await until(() => cr.world.time > t0 && b.state.players?.has(b.sessionId) === true);
  expect(cr.world.time).toBeGreaterThan(t0);
});

test('a reload (same-code join) during the grace replaces the stale player at once', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const a = await joinCrewed(room, 'Ana');
  const w = await welcome(a);
  await until(() => a.state.players?.has(a.sessionId) === true);
  const oldId = a.sessionId;
  a.leave(false);
  await until(() => room.clients.length === 0);
  expect(cr.world.players.has(oldId)).toBe(true);
  const a2 = await colyseus.connectTo(room, { code: w.code });
  await until(() => a2.state.players?.has(a2.sessionId) === true);
  expect(cr.world.players.has(oldId)).toBe(false);
  expect(cr.world.players.size).toBe(6);
  await expect(colyseus.sdk.reconnect(a.reconnectionToken)).rejects.toBeTruthy();
});

const botCount = (cr: CityRoom): number => Array.from(cr.world.players.values()).filter((p) => p.bot).length;

test('room starts with 6 bots; a joining client makes it 1 human + 5 bots', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  expect(botCount(cr)).toBe(6);
  expect(cr.world.players.size).toBe(6);
  const a = await joinCrewed(room, 'Ana');
  await until(() => a.state.players?.size === 6 && a.state.players.has(a.sessionId));
  expect(botCount(cr)).toBe(5);
  expect(cr.world.players.size).toBe(6);
});

test('a dropped client inside the grace keeps the bot count; after the grace a bot is added', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  cr.reconnectSeconds = 0.4;
  const a = await joinCrewed(room, 'Ana');
  await until(() => a.state.players?.has(a.sessionId) === true);
  expect(botCount(cr)).toBe(5);
  a.leave(false);
  await until(() => room.clients.length === 0);
  expect(cr.world.players.has(a.sessionId)).toBe(true);
  expect(botCount(cr)).toBe(5);
  expect(cr.world.players.size).toBe(6);
  await until(() => !cr.world.players.has(a.sessionId), 3000);
  expect(botCount(cr)).toBe(6);
  expect(cr.world.players.size).toBe(6);
});

test('bots are mirrored with bot=true', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await joinCrewed(room, 'Ana');
  await until(() => a.state.players?.size === 6 && a.state.players.has(a.sessionId));
  const flags = Array.from(a.state.players.values()).map((p) => [p.id, p.bot] as const);
  expect(flags.filter(([, b]) => b).length).toBe(5);
  expect(a.state.players.get(a.sessionId)!.bot).toBe(false);
  expect(flags.filter(([id, b]) => b && id.startsWith('bot:')).length).toBe(5);
});

test('away is set across a drop and cleared on reconnect; also set by a stale input', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await joinCrewed(room, 'Ana');
  await until(() => a.state.players?.has(a.sessionId) === true);
  const cr = room as unknown as CityRoom;
  const id = a.sessionId;
  a.send('input', { ...idle, seq: 1 });
  await until(() => cr.world.inputs.get(id) !== undefined);
  expect(cr.world.players.get(id)!.away).toBe(false);
  await until(() => cr.world.players.get(id)!.away === true, 2000); // no further input: stale
  a.send('input', { ...idle, seq: 2 });
  await until(() => cr.world.players.get(id)!.away === false);
  const token = a.reconnectionToken;
  a.leave(false);
  await until(() => room.clients.length === 0);
  await room.waitForNextSimulationTick();
  expect(cr.world.players.get(id)!.away).toBe(true);
  const b = await colyseus.sdk.reconnect<CityState>(token);
  b.send('input', { ...idle, seq: 3 });
  await until(() => cr.world.players.get(id)!.away === false);
});

test('a hit event reaches clients in the events broadcast', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await joinCrewed(room, 'Ana');
  // The victim is a second human: it never walks off or drives away, unlike a roaming bot.
  const b = await joinCrewed(room, 'Beto');
  await until(() => a.state.players?.has(a.sessionId) === true && a.state.players.has(b.sessionId));
  const cr = room as unknown as CityRoom;
  cr.world.phase = 'playing';
  cr.world.phaseT = 900;
  onOpenRoad(cr, a.sessionId);
  const me = cr.world.players.get(a.sessionId)!;
  me.hasPistol = false;
  me.ammo = 0;
  const seen: { type: string; attackerId?: string; victimId?: string }[] = [];
  a.onMessage('events', (ev: { type: string; attackerId?: string; victimId?: string }[]) => {
    for (const e of ev) if (e.type === 'hit' && e.attackerId === a.sessionId && e.victimId === b.sessionId) seen.push(e);
  });
  a.send('input', { ...idle, seq: 1 });
  await room.waitForNextSimulationTick();
  const other = cr.world.players.get(b.sessionId)!;
  other.x = me.x + 1;
  other.y = me.y;
  other.carId = null;
  a.send('input', { ...idle, fire: true, aim: 0, seq: 2 });
  await until(() => seen.length > 0);
  expect(seen[0]!.type).toBe('hit');
});

test('a name join registers a player: welcome carries the id, the code (once) and no crew', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await colyseus.connectTo(room, { name: 'Ana' });
  const w = await welcome(a);
  expect(w.playerId).toMatch(/^p_/);
  expect(typeof w.code).toBe('string');
  expect(w.code!.length).toBeGreaterThanOrEqual(22);
  expect(w.crew).toBeNull();
  const cr = room as unknown as CityRoom;
  expect(cr.world.players.has(a.sessionId)).toBe(false); // crewless: lobby only, no avatar
});

test('rejoining with the code is the same player, named from the account, and gets no code back', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await joinCrewed(room, 'Ana');
  const w = await welcome(a);
  await a.leave();
  const b = await colyseus.connectTo(room, { code: w.code, name: 'Impostor' });
  const w2 = await welcome(b);
  expect(w2.playerId).toBe(w.playerId);
  expect(w2.code).toBeUndefined();
  const cr = room as unknown as CityRoom;
  await until(() => cr.world.players.has(b.sessionId));
  expect(cr.world.players.get(b.sessionId)?.name).toBe('Ana');
});

test('a bad code is refused at join', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  await expect(colyseus.connectTo(room, { code: 'not-a-real-code' })).rejects.toThrow(/codigo/);
  await expect(colyseus.connectTo(room, { code: 12 })).rejects.toBeTruthy();
  expect(room.clients.length).toBe(0);
});

test('the same code in a second tab kicks the first (4001 otra-sesion); one player only', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const a = await joinCrewed(room, 'Ana');
  const w = await welcome(a);
  await until(() => cr.world.players.has(a.sessionId));
  const left = new Promise<[number, string | undefined]>((r) => a.onLeave((code, reason) => r([code, reason])));
  const b = await colyseus.connectTo(room, { code: w.code });
  const [code, reason] = await left;
  expect(code).toBe(4001);
  expect(reason).toBe('otra-sesion');
  await until(() => cr.world.players.has(b.sessionId) && !cr.world.players.has(a.sessionId));
  await new Promise((r) => setTimeout(r, 50));
  expect(room.clients.length).toBe(1);
  const humans = [...cr.world.players.values()].filter((p) => !p.bot);
  expect(humans.map((p) => p.id)).toEqual([b.sessionId]);
  expect(cr.world.players.size).toBe(6);
  expect((await welcome(b)).playerId).toBe(w.playerId);
});

test('crew messages: create, join, errors leave state unchanged, leave', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await colyseus.connectTo(room, { name: 'Ana' });
  const b = await colyseus.connectTo(room, { name: 'Beto' });
  await welcome(a);
  await welcome(b);
  const colour = CREW_COLOURS[2];
  let got = a.waitForMessage('crew');
  a.send('crew:create', { name: 'Los Pibes', colour });
  const made = (await got) as { crew: CrewRec };
  expect(made.crew.name).toBe('Los Pibes');
  let err = b.waitForMessage('crewError');
  b.send('crew:create', { name: 'Otra', colour });
  expect(await err).toEqual({ error: 'colour' });
  err = b.waitForMessage('crewError');
  b.send('crew:join', { invite: 'ZZZZZZ' });
  expect(await err).toEqual({ error: 'invite' });
  err = b.waitForMessage('crewError');
  b.send('crew:create', 'garbage');
  expect(await err).toEqual({ error: 'name' });
  expect((await welcome(b)).crew).toBeNull();
  got = b.waitForMessage('crew');
  b.send('crew:join', { invite: made.crew.invite });
  expect(((await got) as { crew: CrewRec }).crew.members.length).toBe(2);
  expect((await welcome(a)).crew?.members.length).toBe(2);
  got = b.waitForMessage('crew');
  b.send('crew:leave');
  expect(await got).toEqual({ crew: null });
});

test('the world file is written on dispose and reloaded by the next room', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await colyseus.connectTo(room, { name: 'Persistente' });
  const w = await welcome(a);
  await colyseus.cleanup();
  expect(existsSync(worldFile)).toBe(true);
  const data = JSON.parse(readFileSync(worldFile, 'utf8')) as WorldData;
  expect(data.players.some((p) => p.id === w.playerId)).toBe(true);
  expect(readFileSync(worldFile, 'utf8')).not.toContain(w.code!);
  expect(data.clock).toBeGreaterThan(0);
  const room2 = await colyseus.createRoom<CityState>('city', {});
  const b = await colyseus.connectTo(room2, { code: w.code });
  expect((await welcome(b)).playerId).toBe(w.playerId);
});

test('the welcome is also sent unasked right after joining', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await colyseus.connectTo<CityState>(room, { name: 'Ana' });
  const w = (await a.waitForMessage('welcome')) as Welcome;
  expect(w.playerId).toMatch(/^p_/);
});

test('the open world is always playing, from the first state', () => {
  expect(new CityState().phase).toBe('playing');
});

test('turf: gangs own the map, a new crew gets 3 blocks, the sim sees owners/crews/gangs, the schema mirrors owners', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const a = await colyseus.connectTo<CityState>(room, { name: 'Ana' });
  await welcome(a);
  const turf = cr.world.turf!;
  expect(turf).not.toBeNull();
  expect(turf.owner.size).toBe(turf.blocks.blocks.length);
  expect(turf.underAttack.size).toBe(0);
  const gangs = new Set([...turf.gangOf.values()]);
  expect(gangs.size).toBe(3); // 5 roaming bots spread over the 3 gangs
  for (const p of cr.world.players.values()) if (p.bot) expect(turf.gangOf.has(p.id)).toBe(true);
  await until(() => a.state.owners?.size === turf.blocks.blocks.length);
  const colour = cr.accounts.freeColours()[0]!;
  const got = a.waitForMessage('crew');
  a.send('crew:create', { name: `Turf ${Date.now() % 100000}`, colour });
  const made = ((await got) as { crew: CrewRec }).crew;
  const mine = [...turf.owner].filter(([, o]) => o === made.id).map(([b]) => b);
  expect(mine).toHaveLength(3);
  expect(turf.crewOf.get(a.sessionId)).toBe(made.id);
  await until(() => [...a.state.owners.values()].filter((o) => o === made.id).length === 3);
  expect(mine).toContain(cr.data.crews.find((c) => c.id === made.id)?.home);
  const left = a.waitForMessage('crew');
  a.send('crew:leave');
  await left;
  expect(turf.crewOf.has(a.sessionId)).toBe(false);
});

test('turf: a crew is online while a member is connected (grace included); a code rejoin gets the away summary', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const a = await colyseus.connectTo<CityState>(room, { name: 'Ana' });
  const w = await welcome(a);
  const got = a.waitForMessage('crew');
  a.send('crew:create', { name: `Away ${Date.now() % 100000}`, colour: cr.accounts.freeColours()[0]! });
  const made = ((await got) as { crew: CrewRec }).crew;
  expect(cr.onlineCrews().has(made.id)).toBe(true);
  a.leave(false); // dropped: inside the reconnection grace it still counts as online
  await until(() => room.clients.length === 0);
  expect(cr.onlineCrews().has(made.id)).toBe(true);
  // a reload inside the grace takes the session over: not a return from being away
  const g = await colyseus.connectTo(room, { code: w.code });
  expect(((await welcome(g)) as Welcome & { away?: unknown }).away).toBeUndefined();
  await g.leave(true); // gone for good: the away record starts
  await until(() => room.clients.length === 0);
  expect(cr.onlineCrews().has(made.id)).toBe(false);
  cr.turfTick();
  const b = await colyseus.connectTo(room, { code: w.code });
  const wb = (await welcome(b)) as Welcome & { away?: { since: number; lost: number[]; income: number } };
  expect(wb.away).toBeDefined();
  expect(wb.away!.lost).toEqual([]);
  expect(cr.world.turf!.crewOf.get(b.sessionId)).toBe(made.id);
  // the spawn is inside the crew's turf
  const me = cr.world.players.get(b.sessionId)!;
  const at = zoneAt(cr.world.turf!.blocks, me);
  expect(at).not.toBeNull();
  expect(cr.world.turf!.owner.get(at!)).toBe(made.id);  // a live same-code takeover (second tab) is not a return from being away: no away summary
  const c = await colyseus.connectTo(room, { code: w.code });
  const wc = (await welcome(c)) as Welcome & { away?: unknown };
  expect(wc.away).toBeUndefined();
  expect(cr.data.away[wc.playerId]).toBeUndefined();
});

test('turf attacks: a crew with 0 blocks may attack a gang block (re-entry); mirrored; an owner change cancels; a win flips the owner', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const a = await colyseus.connectTo<CityState>(room, { name: 'Ana' });
  await welcome(a);
  const events: GameEvent[] = [];
  a.onMessage('events', (ev: GameEvent[]) => { events.push(...ev); });
  const got = a.waitForMessage('crew');
  a.send('crew:create', { name: `Atk ${Date.now() % 100000}`, colour: cr.accounts.freeColours()[0]! });
  const made = ((await got) as { crew: CrewRec }).crew;
  // Review Focus 3: the crew loses every block, then re-enters on any gang block
  for (const b of cr.territory.blocksOf(made.id)) cr.territory.setOwner(b, 'gang:grises', 'raid');
  expect(cr.territory.blockCount(made.id)).toBe(0);
  const turf = cr.world.turf!;
  let spot = { x: 0, y: 0 };
  const target = turf.blocks.blocks.find((b) => {
    if (!turf.owner.get(b.id)?.startsWith('gang:') || b.area < 3000) return false;
    spot = { ...b.anchors[0]! }; // a standable curb point: the zone counts, no exact teleport needed
    return zoneAt(turf.blocks, spot) === b.id;
  })!;
  const key = String(target.id);
  const me = cr.world.players.get(a.sessionId)!;
  let take = 0;
  let seq = 0;
  // A live client sends input every tick (a silent one goes 'away' after 500 ms and stops counting).
  const hold = setInterval(() => {
    me.x = spot.x; me.y = spot.y; me.health = 100; me.alive = true;
    a.send('input', { ...idle, take, seq: ++seq });
  }, 30);
  try {
    await until(() => (a.state.players.get(a.sessionId)?.ackSeq ?? 0) > 0);
    take = 1;
    await until(() => cr.world.attacks.has(target.id));
    const gang = turf.owner.get(target.id)!;
    // a bot-gang block: GANG_DEFENDERS defenders, one back every GANG_DEFENDER_RESPAWN_S
    expect(cr.world.attacks.get(target.id)).toMatchObject({ attackerCrew: made.id, ownerId: gang, defenders: GANG_DEFENDERS, respawnS: GANG_DEFENDER_RESPAWN_S });
    expect(turf.underAttack.has(target.id)).toBe(true);
    expect(cr.world.players.has(`def:${target.id}:1`) && !cr.world.players.has(`def:${target.id}:2`)).toBe(true);
    await until(() => a.state.attacks?.get(key)?.attackerCrew === made.id);
    expect(a.state.attacks.get(key)!.ownerId).toBe(gang);
    expect(a.state.players.get(`def:${target.id}:1`)?.defBlock).toBe(target.id);
    // Review Focus 4: the owner changes under the attack (a gang shuffle) -> cancelled at once, defenders gone
    const other = gang === 'gang:rulos' ? 'gang:puente' : 'gang:rulos';
    cr.territory.setOwner(target.id, other, 'shuffle');
    expect(cr.world.attacks.size).toBe(0);
    expect(turf.underAttack.has(target.id)).toBe(false);
    expect([...cr.world.players.values()].some((p) => p.defender)).toBe(false);
    await until(() => a.state.attacks.size === 0 && events.some((e) => e.type === 'attackFailed' && e.reason === 'cancelled'));
    // again, and win
    take = 2;
    await until(() => cr.world.attacks.has(target.id));
    const att = cr.world.attacks.get(target.id)!;
    expect(att.ownerId).toBe(other);
    att.defenders = 0;
    for (const p of [...cr.world.players.values()]) if (p.defender) damagePlayer(cr.world, p.id, 1000, null, 'explosion');
    att.progress = 59.5;
    await until(() => cr.territory.owner(target.id) === made.id);
    expect(turf.owner.get(target.id)).toBe(made.id);
    expect(cr.world.attacks.size).toBe(0);
    await until(() => a.state.owners.get(key) === made.id && a.state.attacks.size === 0);
    await until(() => events.some((e) => e.type === 'attackWon' && e.blockId === target.id));
    expect([...cr.world.players.values()].some((p) => p.defender)).toBe(false);
    // defender count = 2 + the owner's unexpired hires on that block
    expect(cr.turf.defenderCount(target.id)).toBe(2);
    const now = cr.turfClock.seconds();
    cr.data.hires.push({ crewId: made.id, blockId: target.id, until: now + 100 }, { crewId: made.id, blockId: target.id, until: now - 1 });
    expect(cr.turf.defenderCount(target.id)).toBe(3);
    expect(cr.turf.defenderRespawnS?.(target.id)).toBe(20); // player-crew block: 2 + hires, one back every 20 s
    // bot-gang blocks are lighter (solo play): GANG_DEFENDERS, one back every GANG_DEFENDER_RESPAWN_S
    const gangBlock = turf.blocks.blocks.find((b) => cr.territory.owner(b.id).startsWith('gang:'))!;
    expect(cr.turf.defenderCount(gangBlock.id)).toBe(GANG_DEFENDERS);
    expect(cr.turf.defenderRespawnS?.(gangBlock.id)).toBe(GANG_DEFENDER_RESPAWN_S);
    expect(GANG_DEFENDERS).toBe(1);
    expect(GANG_DEFENDER_RESPAWN_S).toBe(30);
    expect(cr.turf.attackable(target.id, made.id)).toBe(false); // own block
  } finally {
    clearInterval(hold);
  }
});

test('takeRefused reaches only the presser, at most once per second; an input without take is no press', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const a = await joinCrewed(room, 'Ana');
  const b = await joinCrewed(room, 'Beto');
  // Out of the crew with the avatar still in the world (crew:leave now removes the avatar, so do it in-process): every press is refused.
  cr.accounts.leaveCrew(cr.data.players.find((p) => p.name === 'Ana')!.id);
  cr.turf.crewOf.delete(a.sessionId);
  const refusedTo = (c: typeof a) => {
    const got: GameEvent[] = [];
    c.onMessage('events', (ev: GameEvent[]) => { for (const e of ev) if (e.type === 'takeRefused') got.push(e); });
    return got;
  };
  const ra = refusedTo(a);
  const rb = refusedTo(b);
  let seq = 0;
  a.send('input', { ...idle, seq: ++seq });
  await until(() => a.state.players.get(a.sessionId)?.ackSeq === seq);
  let take = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 600) { // T spam: a press every ~20 ms
    a.send('input', { ...idle, take: ++take, seq: ++seq });
    await new Promise((r) => setTimeout(r, 20));
  }
  await until(() => ra.length > 0);
  await new Promise((r) => setTimeout(r, 100));
  expect(ra).toEqual([{ type: 'takeRefused', playerId: a.sessionId, reason: 'noCrew' }]);
  expect(rb).toEqual([]);
  // inputs without take keep the last value: accepted (acked), no press, no refusal
  const { take: _t, ...noTake } = idle;
  const before = ra.length;
  const t1 = Date.now();
  while (Date.now() - t1 < 1300) {
    a.send('input', { ...noTake, right: true, seq: ++seq });
    await new Promise((r) => setTimeout(r, 30));
  }
  await until(() => a.state.players.get(a.sessionId)?.ackSeq === seq);
  expect(ra.length).toBe(before);
  expect(cr.world.players.get(a.sessionId)!.lastTake).toBe(take);
  // the next real press after the 1 s window is refused (and sent) again
  a.send('input', { ...idle, take: take + 1, seq: ++seq });
  await until(() => ra.length === before + 1);
  expect(rb).toEqual([]);
});

test('crew:leave removes the avatar and starts the lobby timer; crew:info is the own crew only', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const a = await joinCrewed(room, 'Ana');
  const b = await colyseus.connectTo<CityState>(room, { name: 'Beto' });
  await welcome(b);
  const none = await new Promise((r) => { b.onMessage('crew:info', () => r('reply')); b.send('crew:info'); setTimeout(() => r('silent'), 300); });
  expect(none).toBe('silent'); // crewless: nothing to tell
  const info = a.waitForMessage('crew:info');
  a.send('crew:info');
  const msg = (await info) as { name: string; invite: string; members: { name: string; online: boolean }[]; turf: number; raids: string[] };
  expect(msg.name).toBe('Banda Ana');
  expect(msg.invite).toMatch(/^[A-Z2-9]{6}$/);
  expect(msg.members).toEqual([{ name: 'Ana', online: true }]);
  expect(msg.turf).toBe(3);
  expect(msg.raids).toEqual([]);
  expect(cr.world.players.has(a.sessionId)).toBe(true);
  const left = a.waitForMessage('crew');
  a.send('crew:leave');
  expect(await left).toMatchObject({ crew: null, prev: { name: 'Banda Ana' } }); // solo founder: the crew can be rejoined
  expect(cr.world.players.has(a.sessionId)).toBe(false);
  expect((cr as unknown as { lobbySince: Map<string, number> }).lobbySince.has(a.sessionId)).toBe(true);
  a.send('crew:info');
  await new Promise((r) => setTimeout(r, 150)); // no crew any more: no reply, no crash
  const made = b.waitForMessage('crew');
  b.send('crew:create', { name: 'Otra banda', colour: cr.accounts.freeColours()[0]! });
  const bCrew = ((await made) as { crew: CrewRec }).crew;
  const back = a.waitForMessage('crew');
  a.send('crew:join', { invite: bCrew.invite });
  await back;
  expect(cr.world.players.has(a.sessionId)).toBe(true);
  expect((cr as unknown as { lobbySince: Map<string, number> }).lobbySince.has(a.sessionId)).toBe(false);
});

test('crewless join: no player in the world; crew:create adds one inside the crew turf; bots unaffected', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const botsBefore = [...cr.world.players.values()].filter((p) => p.bot).length;
  const a = await colyseus.connectTo<CityState>(room, { name: 'Ana' });
  await welcome(a);
  expect(cr.world.players.has(a.sessionId)).toBe(false);
  expect([...cr.world.players.values()].filter((p) => p.bot).length).toBe(botsBefore);
  expect(botsBefore).toBe(6); // lobby clients are not humans: the full bot set stays
  const got = a.waitForMessage('crew');
  a.send('crew:create', { name: 'Los Pibes', colour: CREW_COLOURS[1] });
  const made = ((await got) as { crew: CrewRec }).crew;
  const p = cr.world.players.get(a.sessionId);
  expect(p).toBeDefined();
  const idx = cr.world.turf!.blocks;
  const at = zoneAt(idx, { x: p!.x, y: p!.y }); // spawns are block anchors: standable curb points of the zone
  expect(at).not.toBeNull();
  expect(cr.territory.owner(at!)).toBe(made.id);
  expect([...cr.world.players.values()].filter((q) => q.bot).length).toBe(5); // 1 human + 5 bots
});

test('crew:join also adds the avatar; a rejoin with a crew spawns at once', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const a = await joinCrewed(room, 'Ana');
  const crew = cr.accounts.crewOf(cr.world.players.get(a.sessionId) ? [...cr.data.players][0]!.id : '')!;
  const b = await colyseus.connectTo<CityState>(room, { name: 'Beto' });
  await welcome(b);
  expect(cr.world.players.has(b.sessionId)).toBe(false);
  const got = b.waitForMessage('crew');
  b.send('crew:join', { invite: crew.invite });
  await got;
  expect(cr.world.players.has(b.sessionId)).toBe(true);
});

test('a connection that stays crewless is dropped after the lobby timeout', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  cr.lobbyMs = 50;
  const a = await colyseus.connectTo<CityState>(room, { name: 'Ana' });
  await welcome(a);
  await new Promise((r) => setTimeout(r, 80));
  cr.turfTick();
  await until(() => room.clients.length === 0);
  expect(cr.world.players.has(a.sessionId)).toBe(false);
});

// ---- final review fixes ---------------------------------------------------------------------------

test('I2: a solo founder who left sees the crew in the welcome and can rejoin it (crew:rejoin)', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const a = await joinCrewed(room, 'Ana');
  const w = await welcome(a);
  const id = w.crew!.id;
  let got = a.waitForMessage('crew');
  a.send('crew:leave');
  await got;
  expect((await welcome(a) as Welcome & { prev?: { id: string } }).prev?.id).toBe(id);
  got = a.waitForMessage('crew');
  a.send('crew:rejoin');
  expect(((await got) as { crew: CrewRec }).crew.id).toBe(id);
  expect(cr.accounts.crew(id)?.dormantSince).toBeNull();
  await until(() => cr.world.players.has(a.sessionId));
  await until(() => a.state.crews.get(id)?.dormant === false);
});

test('I1: lastSeen moves on login and logout', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const a = await joinCrewed(room, 'Ana');
  const w = await welcome(a);
  cr.turfClock.advance(1000);
  await a.leave();
  await until(() => (cr.accounts.player(w.playerId)?.lastSeen ?? 0) >= 1000);
  cr.turfClock.advance(1000);
  await colyseus.connectTo(room, { code: w.code });
  await until(() => (cr.accounts.player(w.playerId)?.lastSeen ?? 0) >= 2000);
});

test('I1: a crew nobody has seen for 14 turf days goes dormant on the turf tick', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const a = await joinCrewed(room, 'Ana');
  const w = await welcome(a);
  await a.leave();
  await until(() => !cr.onlineCrews().has(w.crew!.id));
  cr.turfClock.advance(14 * 86400 + 10);
  cr.turfTick();
  expect(cr.accounts.crew(w.crew!.id)?.dormantSince).not.toBeNull();
  expect(cr.accounts.player(w.playerId)?.crewId).toBeNull();
});

test('M2: a dormant crew that still holds blocks is mirrored with dormant=true', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await joinCrewed(room, 'Ana');
  const id = (await welcome(a)).crew!.id;
  await until(() => a.state.crews?.get(id) !== undefined);
  expect(a.state.crews.get(id)!.dormant).toBe(false);
  const got = a.waitForMessage('crew');
  a.send('crew:leave');
  await got;
  await until(() => a.state.crews.get(id)?.dormant === true);
  expect(a.state.crews.get(id)!.name).toBe('Banda Ana');
});

test('M3: while the sim is paused, non-turf pending events are dropped, turf ones kept', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const pending = (cr as unknown as { pending: GameEvent[] }).pending;
  pending.length = 0;
  pending.push({ type: 'expired', playerId: null }, { type: 'attackFailed', blockId: 1, attackerCrew: 'c_x', reason: 'cancelled' });
  await new Promise((r) => setTimeout(r, 120)); // a few sim ticks with nobody in the world
  expect((cr as unknown as { pending: GameEvent[] }).pending.map((e) => e.type)).toEqual(['attackFailed']);
});

test('I5: at most 5 code-less registrations per IP per 10 min; code logins are not limited', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const codes: string[] = [];
  for (let i = 0; i < 5; i++) {
    const c = await colyseus.connectTo(room, { name: `R${i}` });
    codes.push((await welcome(c)).code!);
    await c.leave();
  }
  await expect(colyseus.connectTo(room, { name: 'R5' })).rejects.toThrow(/registros/);
  const back = await colyseus.connectTo(room, { code: codes[0] });
  expect((await welcome(back)).code).toBeUndefined();
});

test('I5: crew:create and crew:join at most 5 per minute (crewError rate); crew:info at most 1 per second', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const a = await colyseus.connectTo(room, { name: 'Ana' });
  await welcome(a);
  const errs: string[] = [];
  a.onMessage('crewError', (m: { error: string }) => errs.push(m.error));
  for (let i = 0; i < 6; i++) a.send('crew:join', { invite: 'ZZZZZZ' });
  await until(() => errs.length === 6);
  expect(errs).toEqual(['invite', 'invite', 'invite', 'invite', 'invite', 'rate']);
  errs.length = 0;
  for (let i = 0; i < 6; i++) a.send('crew:create', 'garbage');
  await until(() => errs.length === 6);
  expect(errs.at(-1)).toBe('rate');
  expect(errs.slice(0, 5)).toEqual(['name', 'name', 'name', 'name', 'name']);
  const b = await joinCrewed(room, 'Beto');
  let infos = 0;
  b.onMessage('crew:info', () => { infos++; });
  for (let i = 0; i < 4; i++) b.send('crew:info');
  await new Promise((r) => setTimeout(r, 200));
  expect(infos).toBe(1);
});

test('I5: clientIp prefers cf-connecting-ip, then the last x-forwarded-for hop, then the socket ip', () => {
  expect(clientIp({ headers: { 'cf-connecting-ip': '203.0.113.4', 'x-forwarded-for': '198.51.100.9' }, ip: '127.0.0.1' })).toBe('203.0.113.4');
  expect(clientIp({ headers: { 'x-forwarded-for': '192.0.2.6, 192.0.2.5' }, ip: '192.0.2.6, 192.0.2.5' })).toBe('192.0.2.5');
  expect(clientIp({ headers: {}, ip: '::1' })).toBe('::1');
  expect(clientIp({})).toBe('unknown');
  let t = 0;
  const rl = new RateLimiter(2, 1000, () => t);
  expect([rl.hit('a'), rl.hit('a'), rl.hit('a'), rl.hit('b')]).toEqual([true, true, false, true]);
  t = 1000;
  expect(rl.hit('a')).toBe(true);
});

test('I4: a world saved against another blocks.json refuses to start; a fresh one records the hash', async () => {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  expect(cr.data.blocksHash).toMatch(/^[0-9a-f]{64}$/);
  expect(Object.keys(cr.data.blockCentroids ?? {}).length).toBe(cr.turf.blocks.blocks.length);
  await colyseus.cleanup();
  const saved = JSON.parse(readFileSync(worldFile, 'utf8')) as WorldData;
  expect(saved.blocksHash).toBe(cr.data.blocksHash);
  writeFileSync(worldFile, JSON.stringify({ ...saved, blocksHash: 'f'.repeat(64) }));
  await expect(colyseus.createRoom<CityState>('city', {})).rejects.toThrow(/MG_REMAP_BLOCKS/);
});
