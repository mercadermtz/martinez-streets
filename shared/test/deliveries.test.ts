import { expect, test } from 'vitest';
import { makeTestData, makeTestWorld, idle, nid } from './helpers';
import { loadGameMap } from '../src/gameMap';
import { addPlayer, removePlayer, stepWorld } from '../src/sim/world';
import { deliveryPlaces, dropPackage, makeOffer, stepDeliveries } from '../src/sim/deliveries';
import { nodePos } from '../src/roadGraph';
import { isSolid } from '../src/collision';
import { DELIVERY_MAX_DIST, DELIVERY_MIN_DIST, MISSION_RADIUS } from '../src/constants';
import type { Offer, Player, World } from '../src/types';
import { createWorld } from '../src/sim/world';
import { readFileSync } from 'node:fs';
import { neighborsIgnoringOneWay } from '../src/roadGraph';
import { chooseSpawn } from '../src/sim/spawn';
import type { MapData } from '../src/types';

function playing(): World {
  const w = makeTestWorld();
  w.phase = 'playing';
  w.phaseT = 900;
  return w;
}
function put(p: Player, x: number, y: number): void {
  p.x = x;
  p.y = y;
}
const offer = (over: Partial<Offer> = {}): Offer => ({
  id: 'o1', pickup: { x: 0, y: 0, name: 'A' }, dropoff: { x: 400, y: 0, name: 'B' }, payout: 300, timeLimit: 80, expiresAt: Infinity, ...over,
});

test('offers use reachable road points, distinct, in distance range', () => {
  const w = makeTestWorld();
  const g = w.map.graph;
  const nodes = new Set(g.ids.map((id) => `${nodePos(g, id).x},${nodePos(g, id).y}`));
  for (let i = 0; i < 200; i++) {
    const o = makeOffer(w);
    expect(`${o.pickup.x},${o.pickup.y}`).not.toBe(`${o.dropoff.x},${o.dropoff.y}`);
    const d = Math.hypot(o.pickup.x - o.dropoff.x, o.pickup.y - o.dropoff.y);
    expect(d).toBeGreaterThanOrEqual(DELIVERY_MIN_DIST);
    expect(d).toBeLessThanOrEqual(DELIVERY_MAX_DIST);
    expect(nodes.has(`${o.pickup.x},${o.pickup.y}`)).toBe(true);
    expect(nodes.has(`${o.dropoff.x},${o.dropoff.y}`)).toBe(true);
    expect(o.pickup.name).toMatch(/^N\d+$/);
  }
});

test('POIs whose node is off the road graph are never used', () => {
  const data = makeTestData();
  data.pois.push({ id: 'bad', name: 'Ghost', x: 50, y: 50, node: 999999 });
  const w = createWorld(loadGameMap(data, { offroadSolid: false }), 3);
  for (let i = 0; i < 100; i++) {
    const o = makeOffer(w);
    expect(o.pickup.name).not.toBe('Ghost');
    expect(o.dropoff.name).not.toBe('Ghost');
  }
});

test('both ends stay inside the mission area when the map is larger than it', () => {
  // Hot zone moved to the corner: only places within MISSION_RADIUS (450 m) of (0,0) qualify.
  const data = makeTestData();
  data.hotZone = { x: 0, y: 0, r: 150 };
  const w = createWorld(loadGameMap(data, { offroadSolid: false }), 1);
  w.cars.clear();
  for (let i = 0; i < 1000; i++) {
    const o = makeOffer(w);
    expect(Math.hypot(o.pickup.x, o.pickup.y)).toBeLessThanOrEqual(MISSION_RADIUS);
    expect(Math.hypot(o.dropoff.x, o.dropoff.y)).toBeLessThanOrEqual(MISSION_RADIUS);
  }
});

test('payout and timer formula', () => {
  // Two POIs 400 m apart and nothing else: the offer must be that pair.
  // (Delivery points are cached per map, so build the map with only those POIs.)
  const data = makeTestData();
  data.pois = data.pois.filter((p) => p.node === nid(0) || p.node === nid(4));
  const w = createWorld(loadGameMap(data, { offroadSolid: false }), 1);
  const o = makeOffer(w);
  expect(Math.hypot(o.pickup.x - o.dropoff.x, o.pickup.y - o.dropoff.y)).toBe(400);
  expect(o.payout).toBe(300);
  expect(o.timeLimit).toBe(80);
});

test('pickup, deliver, cash paid', () => {
  const w = playing();
  const p = addPlayer(w, 'a', 'Ana');
  p.offer = offer();
  put(p, 3, 0);
  let ev = stepDeliveries(w, 0.03);
  expect(ev).toContainEqual({ type: 'pickedUp', playerId: 'a', stolen: false });
  expect(ev.find((e) => e.type === 'pickedUp')).not.toHaveProperty('dropId');
  expect(p.offer).toBeNull();
  expect(p.carrying).toMatchObject({ offerId: 'o1', payout: 300, deadline: w.time + 80 });
  put(p, 397, 0);
  ev = stepDeliveries(w, 0.03);
  expect(ev).toContainEqual({ type: 'delivered', playerId: 'a', payout: 300 });
  expect(p.cash).toBe(300);
  expect(p.carrying).toBeNull();
  expect(p.offer).not.toBeNull(); // a new offer follows
});

test('carried package expires', () => {
  const w = playing();
  const p = addPlayer(w, 'a', 'Ana');
  put(p, 1000, 1000);
  p.carrying = { offerId: 'o1', dropoff: { x: 400, y: 0, name: 'B' }, payout: 300, deadline: 50 };
  w.time = 49;
  expect(stepDeliveries(w, 0.03)).toEqual([]);
  w.time = 50.5;
  const ev = stepDeliveries(w, 0.03);
  expect(ev).toContainEqual({ type: 'expired', playerId: 'a' });
  expect(p.carrying).toBeNull();
});

test('drop on disconnect; another player steals it and is paid on delivery', () => {
  const w = playing();
  const a = addPlayer(w, 'a', 'Ana');
  const b = addPlayer(w, 'b', 'Beto');
  put(a, 200, 200);
  put(b, 300, 300);
  b.offer = offer({ id: 'ob', pickup: { x: 900, y: 900, name: 'Z' } });
  a.carrying = { offerId: 'o1', dropoff: { x: 400, y: 0, name: 'B' }, payout: 300, deadline: w.time + 60 };
  const ev = removePlayer(w, 'a');
  expect(w.players.has('a')).toBe(false);
  expect(w.drops.size).toBe(1);
  const d = [...w.drops.values()][0]!;
  expect(ev).toContainEqual({ type: 'dropped', dropId: d.id, fromId: 'a' });
  put(b, d.x + 2, d.y);
  const ev2 = stepDeliveries(w, 0.03);
  expect(ev2).toContainEqual({ type: 'pickedUp', playerId: 'b', stolen: true, dropId: d.id });
  expect(w.drops.size).toBe(0);
  expect(b.offer?.id).toBe('ob'); // own offer kept
  expect(b.carrying?.deadline).toBe(d.pkg.deadline);
  put(b, 399, 0);
  stepDeliveries(w, 0.03);
  expect(b.cash).toBe(300);
});

test('a drop out of reach is not taken; in a car the larger radius applies; drops expire', () => {
  const w = playing();
  const b = addPlayer(w, 'b', 'Beto');
  w.drops.set('d1', { id: 'd1', x: 100, y: 100, pkg: { offerId: 'o', dropoff: { x: 0, y: 0, name: 'X' }, payout: 1, deadline: 10 } });
  put(b, 105, 100);
  stepDeliveries(w, 0.03);
  expect(b.carrying).toBeNull();
  b.carId = 'car';
  stepDeliveries(w, 0.03);
  expect(b.carrying).not.toBeNull();
  w.drops.set('d2', { id: 'd2', x: 0, y: 0, pkg: { offerId: 'o', dropoff: { x: 0, y: 0, name: 'X' }, payout: 1, deadline: 10 } });
  w.time = 11;
  const ev = stepDeliveries(w, 0.03);
  expect(ev).toContainEqual({ type: 'expired', playerId: null });
  expect(w.drops.size).toBe(0);
});

test('two players reach a drop in the same tick: first wins', () => {
  const w = playing();
  const a = addPlayer(w, 'a', 'Ana');
  const b = addPlayer(w, 'b', 'Beto');
  w.drops.set('d1', { id: 'd1', x: 100, y: 100, pkg: { offerId: 'o', dropoff: { x: 0, y: 0, name: 'X' }, payout: 1, deadline: 99 } });
  put(a, 101, 100);
  put(b, 100, 101);
  const ev = stepDeliveries(w, 0.03);
  expect(a.carrying).not.toBeNull();
  expect(b.carrying).toBeNull();
  expect(ev.filter((e) => e.type === 'pickedUp')).toEqual([{ type: 'pickedUp', playerId: 'a', stolen: true, dropId: 'd1' }]);
});

test('carrying player cannot take a second package', () => {
  const w = playing();
  const a = addPlayer(w, 'a', 'Ana');
  put(a, 100, 100);
  a.carrying = { offerId: 'o1', dropoff: { x: 400, y: 0, name: 'B' }, payout: 300, deadline: 99 };
  w.drops.set('d1', { id: 'd1', x: 100, y: 100, pkg: { offerId: 'o2', dropoff: { x: 0, y: 0, name: 'X' }, payout: 1, deadline: 99 } });
  stepDeliveries(w, 0.03);
  expect(a.carrying?.offerId).toBe('o1');
  expect(w.drops.size).toBe(1);
});

test('dropPackage with nothing carried does nothing', () => {
  const w = playing();
  addPlayer(w, 'a', 'Ana');
  expect(dropPackage(w, 'a')).toEqual([]);
  expect(dropPackage(w, 'nobody')).toEqual([]);
});

test('no offers in lobby, countdown or results; dead players get none', () => {
  const w = makeTestWorld();
  const a = addPlayer(w, 'a', 'Ana');
  for (const ph of ['lobby', 'countdown', 'results'] as const) {
    w.phase = ph;
    stepDeliveries(w, 0.03);
    expect(a.offer).toBeNull();
  }
  w.phase = 'playing';
  a.alive = false;
  stepDeliveries(w, 0.03);
  expect(a.offer).toBeNull();
  a.alive = true;
  stepDeliveries(w, 0.03);
  expect(a.offer).not.toBeNull();
});

test('stepWorld wires deliveries: a playing player gets an offer', () => {
  const w = playing();
  const a = addPlayer(w, 'a', 'Ana');
  stepWorld(w, new Map([['a', idle()]]), 0.03);
  expect(a.offer).not.toBeNull();
});

test('with offroadSolid, POIs with no reachable cell within DELIVERY_RADIUS are never offered', () => {
  const data = makeTestData();
  // An island road far (> 40 m) from the grid, and a node with no edges at all (its cell stays solid).
  // Plus a service road from the grid into the building at 130..170 (a fuel-station canopy): its
  // end node is on the open raster but every cell around it is inside the building.
  data.roads.nodes.push(
    { id: 5001, x: 250, y: 45 }, { id: 5002, x: 250, y: 55 }, { id: 5003, x: 150, y: 350 },
    { id: 5004, x: 150, y: 100 }, { id: 5005, x: 150, y: 150 },
  );
  data.roads.edges.push(
    { id: 9001, a: 5001, b: 5002, oneway: false, cls: 'service' },
    { id: 9002, a: 5004, b: 5005, oneway: false, cls: 'service' },
  );
  data.pois.push(
    { id: 'isl', name: 'Island', x: 250, y: 50, node: 5001 },
    { id: 'lone', name: 'Lonely', x: 150, y: 350, node: 5003 },
    { id: 'can', name: 'Canopy', x: 150, y: 150, node: 5005 },
  );
  const w = createWorld(loadGameMap(data), 5);
  const names = new Set(deliveryPlaces(w.map).map((p) => p.name));
  expect(names.has('Island')).toBe(false);
  expect(names.has('Lonely')).toBe(false);
  expect(names.has('Canopy')).toBe(false);
  expect(names.has('N12')).toBe(true);
  expect(names.size).toBe(25);
  for (let i = 0; i < 300; i++) {
    const o = makeOffer(w);
    for (const n of [o.pickup.name, o.dropoff.name]) expect(n).toMatch(/^N\d+$/);
  }
  // Without the raster every graph POI stays in the pool.
  const open = createWorld(loadGameMap(data, { offroadSolid: false }), 5);
  expect(deliveryPlaces(open.map).length).toBe(28);
});

test('an unpicked offer expires after 2 x timeLimit; a fresh offer follows on the next tick', () => {
  const w = playing();
  const p = addPlayer(w, 'a', 'Ana');
  put(p, 1000, 1000);
  stepDeliveries(w, 0.03);
  const o = p.offer!;
  expect(o).not.toBeNull();
  w.time += 2 * o.timeLimit - 0.5;
  expect(stepDeliveries(w, 0.03)).toEqual([]);
  expect(p.offer).toBe(o);
  w.time += 1;
  expect(stepDeliveries(w, 0.03)).toContainEqual({ type: 'expired', playerId: 'a' });
  expect(p.offer).toBeNull();
  stepDeliveries(w, 0.03);
  expect(p.offer).not.toBeNull();
  expect(p.offer!.id).not.toBe(o.id);
});

test('every POI and spawn node stays reachable on v2', () => {
  const data = JSON.parse(readFileSync(new URL('../data/martinez.json', import.meta.url), 'utf8')) as MapData;
  expect(data.version).toBe(2);
  const w = createWorld(loadGameMap(data), 11);
  const g = w.map.graph;
  // Largest connected component of the road graph (one-ways ignored) is the playable network.
  const comp = new Map<number, number>();
  const sizes: number[] = [];
  for (const id of g.ids) {
    if (comp.has(id)) continue;
    const c = sizes.length;
    let n = 0;
    const stack = [id];
    comp.set(id, c);
    while (stack.length) {
      const cur = stack.pop()!;
      n++;
      for (const nb of neighborsIgnoringOneWay(g, cur)) if (!comp.has(nb)) { comp.set(nb, c); stack.push(nb); }
    }
    sizes.push(n);
  }
  const main = sizes.indexOf(Math.max(...sizes));
  const usedPois = data.pois.filter((p) => g.idToIndex.has(p.node));
  expect(usedPois.length).toBeGreaterThan(20);
  for (const p of usedPois) expect(comp.get(p.node), `poi ${p.name}`).toBe(main);
  for (let i = 0; i < 300; i++) {
    const s = chooseSpawn(w);
    expect(isSolid(w.map.collision, s), `spawn ${i}`).toBe(false);
  }
});
