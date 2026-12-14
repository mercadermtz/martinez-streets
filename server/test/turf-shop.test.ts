import { createServer } from 'node:net';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { boot, type ColyseusTestServer } from '@colyseus/testing';
import config from '@colyseus/tools';
import { blockAt, damagePlayer, loadBlocks, makeRng, type BlockIndex, type Player, type World } from '@mg/shared';
import { CityRoom } from '../src/CityRoom';
import type { CityState } from '../src/schema';
import { Accounts, isErr } from '../src/turf/accounts';
import { CREW_COLOURS, DAY, HIRE_DURATION, SHOP_PRICES } from '../src/turf/config';
import { buy } from '../src/turf/shop';
import { emptyWorld, type CrewRec, type WorldData } from '../src/turf/store';
import { Territory } from '../src/turf/territory';

const blocks: BlockIndex = loadBlocks(
  JSON.parse(readFileSync(new URL('../../shared/data/blocks.json', import.meta.url), 'utf8')) as Parameters<typeof loadBlocks>[0],
);

// ---- unit: shop.buy -------------------------------------------------------------------------

let data: WorldData;
let now: number;
const clock = { seconds: (): number => now };
let terr: Territory;
let crew: CrewRec;
let other: CrewRec;
let world: Pick<World, 'players'>;
let me: Player;

/** A point inside block `id`. */
const inside = (id: number): { x: number; y: number } => ({ ...blocks.byId.get(id)!.interiorPoint });
const ownBlocks = (c: CrewRec): number[] => Object.entries(data.owners).filter(([, o]) => o === c.id).map(([b]) => Number(b));
const place = (id: number): void => { Object.assign(me, inside(id)); };

beforeEach(() => {
  data = emptyWorld();
  now = 1000;
  const acc = new Accounts(data, clock);
  terr = new Territory(blocks, data, clock, makeRng(3).next);
  terr.initGangs();
  const mk = (n: number): CrewRec => {
    const p = acc.register(`P${n}`);
    const c = acc.createCrew(p.playerId, `Crew${n}`, CREW_COLOURS[n] as string);
    if (isErr(c)) throw new Error(c.error);
    terr.grantStartingTurf(c.id);
    return c;
  };
  crew = mk(0);
  other = mk(1);
  crew.bank = 5000;
  me = { id: 's1', x: 0, y: 0, health: 100, alive: true, armor: false, hasPistol: true, ammo: 10 } as Player;
  world = { players: new Map([['s1', me]]) };
  place(ownBlocks(crew)[0]!);
});

const ctx = () => ({ data, clock, territory: terr, blocks, world });

test('ammo: +24 rounds for $150 from the crew bank', () => {
  const r = buy(ctx(), crew.id, 's1', 'ammo');
  expect(r).toEqual({ ok: true, bank: 5000 - SHOP_PRICES.ammo });
  expect(crew.bank).toBe(4850);
  expect(me.ammo).toBe(34);
});

test('vest: +50 max health and +50 health for $400, no stacking, not charged twice', () => {
  me.health = 80;
  expect(buy(ctx(), crew.id, 's1', 'vest')).toEqual({ ok: true, bank: 4600 });
  expect(me.armor).toBe(true);
  expect(me.health).toBe(130);
  expect(buy(ctx(), crew.id, 's1', 'vest')).toEqual({ ok: false, error: 'already' });
  expect(crew.bank).toBe(4600);
  expect(me.health).toBe(130);
});

test('vest: health is capped at the new max, and the vest is lost on death', () => {
  me.health = 100;
  buy(ctx(), crew.id, 's1', 'vest');
  expect(me.health).toBe(150);
  const w = { players: new Map([['s1', me]]), cars: new Map(), drops: new Map(), time: 0 } as unknown as World;
  me.carId = null;
  damagePlayer(w, 's1', 500, null, 'fist');
  expect(me.armor).toBe(false);
  expect(me.alive).toBe(false);
});

test('defender: $600, +1 hire on the block you stand in for 24 h of turf clock; stacks; expires', () => {
  const b = ownBlocks(crew)[0]!;
  expect(buy(ctx(), crew.id, 's1', 'defender')).toEqual({ ok: true, bank: 4400 });
  expect(buy(ctx(), crew.id, 's1', 'defender')).toEqual({ ok: true, bank: 3800 });
  expect(data.hires).toEqual([{ crewId: crew.id, blockId: b, until: now + HIRE_DURATION }, { crewId: crew.id, blockId: b, until: now + HIRE_DURATION }]);
  expect(terr.hiresOn(b)).toBe(2);
  const gang = terr.raidWinChance(b);
  expect(gang).toBeCloseTo(0.15);
  now += DAY - 1;
  expect(terr.hiresOn(b)).toBe(2);
  now += 1;
  expect(terr.hiresOn(b)).toBe(0);
  terr.tick(new Set([crew.id]));
  expect(data.hires).toHaveLength(0); // pruned on the Territory tick
});

test('defender: a chosen own block other than the one you stand in', () => {
  const [a, c] = ownBlocks(crew);
  place(a!);
  expect(buy(ctx(), crew.id, 's1', 'defender', { blockId: c! })).toEqual({ ok: true, bank: 4400 });
  expect(terr.hiresOn(c!)).toBe(1);
  expect(terr.hiresOn(a!)).toBe(0);
});

test('defender: a block that is not the crew\'s is refused (block); no state change', () => {
  const theirs = ownBlocks(other)[0]!;
  expect(buy(ctx(), crew.id, 's1', 'defender', { blockId: theirs })).toEqual({ ok: false, error: 'block' });
  expect(buy(ctx(), crew.id, 's1', 'defender', { blockId: 999999 })).toEqual({ ok: false, error: 'block' });
  expect(crew.bank).toBe(5000);
  expect(data.hires).toHaveLength(0);
});

test('not enough money: error money, nothing changes', () => {
  crew.bank = 399;
  expect(buy(ctx(), crew.id, 's1', 'vest')).toEqual({ ok: false, error: 'money' });
  expect(buy(ctx(), crew.id, 's1', 'defender')).toEqual({ ok: false, error: 'money' });
  expect(crew.bank).toBe(399);
  expect(me.armor).toBe(false);
  expect(data.hires).toHaveLength(0);
  crew.bank = 150;
  expect(buy(ctx(), crew.id, 's1', 'ammo')).toEqual({ ok: true, bank: 0 });
});

test('the curb of an own block counts as inside own turf (a block anchor, off the polygon)', () => {
  const own = blocks.byId.get(ownBlocks(crew)[0]!)!;
  const curb = own.anchors.find((a) => blockAt(blocks, a) === null);
  expect(curb).toBeDefined();
  Object.assign(me, curb);
  expect(buy(ctx(), crew.id, 's1', 'ammo')).toEqual({ ok: true, bank: 5000 - SHOP_PRICES.ammo });
  expect(buy(ctx(), crew.id, 's1', 'defender')).toEqual({ ok: true, bank: 5000 - SHOP_PRICES.ammo - SHOP_PRICES.defender });
  expect(data.hires.at(-1)?.blockId).toBe(own.id);
});

test('outside own turf (rival block, gang block, street, dead): error place, nothing changes', () => {
  place(ownBlocks(other)[0]!);
  expect(buy(ctx(), crew.id, 's1', 'ammo')).toEqual({ ok: false, error: 'place' });
  const gangBlock = blocks.blocks.find((b) => data.owners[b.id]?.startsWith('gang:'))!;
  place(gangBlock.id);
  expect(buy(ctx(), crew.id, 's1', 'vest')).toEqual({ ok: false, error: 'place' });
  me.x = -99999; me.y = -99999;
  expect(buy(ctx(), crew.id, 's1', 'defender')).toEqual({ ok: false, error: 'place' });
  place(ownBlocks(crew)[0]!);
  me.alive = false;
  expect(buy(ctx(), crew.id, 's1', 'ammo')).toEqual({ ok: false, error: 'place' });
  expect(crew.bank).toBe(5000);
  expect(me.ammo).toBe(10);
  expect(data.hires).toHaveLength(0);
});

test('a hire follows the crew: ownership change drops it from the new owner\'s counts', () => {
  const b = ownBlocks(crew)[0]!;
  buy(ctx(), crew.id, 's1', 'defender');
  terr.setOwner(b, other.id, 'attack');
  expect(terr.hiresOn(b)).toBe(0);
});

// ---- room: messages, delivery payouts, mirroring ---------------------------------------------

let colyseus: ColyseusTestServer;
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
beforeAll(async () => {
  process.env.MG_WORLD_FILE = join(mkdtempSync(join(tmpdir(), 'mg-shop-')), 'world.json');
  colyseus = await boot(config({ initializeGameServer: (gs) => { gs.define('city', CityRoom); } }), await freePort());
}, 30_000);
afterAll(async () => { await colyseus.shutdown(); });
beforeEach(async () => { await colyseus.cleanup(); });

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('until: timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}
type Cl = { onMessage(t: string, cb: (m: unknown) => void): unknown };
const collect = (c: Cl, type: string): unknown[] => { const out: unknown[] = []; c.onMessage(type, (m: unknown) => { out.push(m); }); return out; };

async function setup(withCrew = true) {
  const room = await colyseus.createRoom<CityState>('city', {});
  const cr = room as unknown as CityRoom;
  const a = await colyseus.connectTo(room, { name: 'Ana' });
  const bought = collect(a, 'bought');
  const errs = collect(a, 'buyError');
  let crewRec: CrewRec | null = null;
  if (withCrew) {
    const got = a.waitForMessage('crew');
    a.send('crew:create', { name: `Shop${Date.now() % 100000}`, colour: cr.accounts.freeColours()[0]! });
    crewRec = ((await got) as { crew: CrewRec }).crew;
    const mine = Object.entries(cr.data.owners).filter(([, o]) => o === crewRec!.id).map(([b]) => Number(b));
    const p = cr.world.players.get(a.sessionId)!;
    Object.assign(p, inside(mine[0]!));
    p.alive = true;
  }
  return { room, cr, a, bought, errs, crewRec, p: cr.world.players.get(a.sessionId)! };
}

test('room: buy replies bought {item, bank} and applies the effect; the bank is mirrored', async () => {
  const { cr, a, bought, crewRec, p } = await setup();
  const c = cr.data.crews.find((x) => x.id === crewRec!.id)!;
  c.bank = 1000;
  const ammo0 = p.ammo;
  a.send('buy', { item: 'ammo' });
  await until(() => bought.length === 1);
  expect(bought[0]).toEqual({ item: 'ammo', bank: 850 });
  expect(p.ammo).toBe(ammo0 + 24);
  a.send('buy', { item: 'vest' });
  await until(() => bought.length === 2);
  expect(p.armor).toBe(true);
  await until(() => a.state.players.get(a.sessionId)?.armor === true);
  await until(() => a.state.crews.get(crewRec!.id)?.bank === 450);
  const m = a.state.crews.get(crewRec!.id)!;
  expect([m.name, m.colour, m.members]).toEqual([c.name, c.colour, 1]);
  expect((m as unknown as Record<string, unknown>).invite).toBeUndefined();
});

test('room: hostile or invalid buy messages are rejected with no state change', async () => {
  const { cr, a, errs, crewRec, p } = await setup();
  const c = cr.data.crews.find((x) => x.id === crewRec!.id)!;
  c.bank = 5000;
  const ammo0 = p.ammo;
  const bad: unknown[] = [undefined, null, 'ammo', 7, [], {}, { item: 'rocket' }, { item: 5 }, { item: 'ammo', extra: 1 }, { item: 'ammo', blockId: 3 },
    { item: 'defender', blockId: 'x' }, { item: 'defender', blockId: 1.5 }, { item: 'defender', blockId: -1 }, { item: 'defender', blockId: null }, { item: '__proto__' }];
  for (let i = 0; i < bad.length; i += 5) {
    for (const m of bad.slice(i, i + 5)) a.send('buy', m);
    await until(() => errs.length === Math.min(bad.length, i + 5));
    await new Promise((r) => setTimeout(r, 1050)); // stay under the buy rate limit
  }
  expect(errs.every((e) => (e as { error: string }).error === 'item')).toBe(true);
  expect(c.bank).toBe(5000);
  expect(p.ammo).toBe(ammo0);
  expect(cr.data.hires).toHaveLength(0);
  expect(p.armor).toBe(false);
});

test('room: money, place, block, already, crew errors', async () => {
  const { room, cr, a, errs, crewRec, p } = await setup();
  const c = cr.data.crews.find((x) => x.id === crewRec!.id)!;
  c.bank = 100;
  a.send('buy', { item: 'ammo' });
  await until(() => errs.length === 1);
  expect(errs[0]).toEqual({ error: 'money' });
  c.bank = 5000;
  const gang = blocks.blocks.find((b) => cr.data.owners[b.id]?.startsWith('gang:'))!;
  const home = { x: p.x, y: p.y };
  Object.assign(p, inside(gang.id));
  a.send('buy', { item: 'ammo' });
  await until(() => errs.length === 2);
  expect(errs[1]).toEqual({ error: 'place' });
  Object.assign(p, home);
  a.send('buy', { item: 'defender', blockId: gang.id });
  await until(() => errs.length === 3);
  expect(errs[2]).toEqual({ error: 'block' });
  a.send('buy', { item: 'vest' });
  await until(() => c.bank === 4600);
  await new Promise((r) => setTimeout(r, 1100)); // clear the rate window
  a.send('buy', { item: 'vest' });
  await until(() => errs.length === 4);
  expect(errs[3]).toEqual({ error: 'already' });
  expect(c.bank).toBe(4600);
  // no crew
  const b = await colyseus.connectTo(room as never, { name: 'Beto' });
  const berrs = collect(b, 'buyError');
  b.send('buy', { item: 'ammo' });
  await until(() => berrs.length === 1);
  expect(berrs[0]).toEqual({ error: 'crew' });
});

test('room: buys are limited to 5 per second per player', async () => {
  const { cr, a, bought, errs, crewRec } = await setup();
  const c = cr.data.crews.find((x) => x.id === crewRec!.id)!;
  c.bank = 100000;
  for (let i = 0; i < 12; i++) a.send('buy', { item: 'ammo' });
  await until(() => bought.length + errs.length === 12);
  expect(bought).toHaveLength(5);
  expect(errs.every((e) => (e as { error: string }).error === 'rate')).toBe(true);
  expect(c.bank).toBe(100000 - 5 * 150);
});

test('room: delivery payouts go to the crew bank; a player without a crew earns nothing', async () => {
  const { room, cr, a, crewRec } = await setup();
  const c = cr.data.crews.find((x) => x.id === crewRec!.id)!;
  const b0 = c.bank;
  cr.creditDelivery(a.sessionId, 275);
  expect(c.bank).toBe(b0 + 275);
  await until(() => a.state.crews.get(crewRec!.id)?.bank === b0 + 275);
  cr.creditDelivery('bot:1', 100); // bots have no account
  cr.creditDelivery('nobody', 100);
  const total = cr.data.crews.reduce((s, x) => s + x.bank, 0);
  const b = await colyseus.connectTo(room as never, { name: 'Beto' }); // an account without a crew: no credit
  cr.creditDelivery(b.sessionId, 500);
  expect(cr.data.crews.reduce((s, x) => s + x.bank, 0)).toBe(total);
});
