import { expect, test } from 'vitest';
import { CAR_RADIUS, WALKER_RADIUS, loadGameMap } from '@mg/shared';
import { pushOutOfCircles } from '../src/predict';
import { OnlineSession } from '../src/online';
import type { CityRoom } from '../src/net';

test('pushOutOfCircles moves a body to the contact distance and reports contact', () => {
  const p = { x: 1, y: 0 };
  expect(pushOutOfCircles(p, 2 * CAR_RADIUS, [{ x: 0, y: 0 }])).toBe(true);
  expect(p.x).toBeCloseTo(2 * CAR_RADIUS);
  expect(p.y).toBeCloseTo(0);
  const q = { x: 10, y: 10 };
  expect(pushOutOfCircles(q, CAR_RADIUS + WALKER_RADIUS, [{ x: 0, y: 0 }, { x: 20, y: 0 }])).toBe(false);
  expect(q).toEqual({ x: 10, y: 10 });
  const r = { x: 5, y: 5 }; // exactly on the centre: pushed out along +x
  expect(pushOutOfCircles(r, 2.4, [{ x: 5, y: 5 }])).toBe(true);
  expect(Math.hypot(r.x - 5, r.y - 5)).toBeCloseTo(2.4);
});

/** A minimal stand-in for a colyseus.js Room carrying the mirrored CityState. */
type PS = { id: string; x: number; y: number; angle: number; alive: boolean; carId: string; ackSeq: number };
type CS = { id: string; x: number; y: number; angle: number; speed: number };
function fakeRoom(sessionId: string) {
  const patch: (() => void)[] = [];
  const leave: ((code: number) => void)[] = [];
  const state = { players: new Map<string, PS>(), cars: new Map<string, CS>() };
  const room = {
    sessionId,
    reconnectionToken: `room:${sessionId}`,
    state,
    sent: [] as unknown[],
    onStateChange: (cb: () => void) => { patch.push(cb); },
    onMessage: () => {},
    onLeave: (cb: (code: number) => void) => { leave.push(cb); },
    send: (_t: string, m: unknown) => { room.sent.push(m); },
    patch: () => { for (const cb of patch) cb(); },
    drop: (code: number) => { for (const cb of leave) cb(code); },
  };
  return room;
}
const asRoom = (r: ReturnType<typeof fakeRoom>): CityRoom => r as unknown as CityRoom;

function emptyMap() {
  return loadGameMap({
    version: 2, origin: { lat: 0, lon: 0 }, bounds: { minX: -50, minY: -50, maxX: 50, maxY: 50 },
    boundary: [{ x: -50, y: -50 }, { x: 50, y: -50 }, { x: 50, y: 50 }, { x: -50, y: 50 }],
    roads: { nodes: [], edges: [] }, buildings: [], areas: [], lines: [], labels: [], pois: [], hotZone: { x: 0, y: 0, r: 10 },
  }, { offroadSolid: false });
}

const me = (over: Partial<PS>): PS => ({ id: 'me', x: 0, y: 0, angle: 0, alive: true, carId: '', ackSeq: 0, ...over });

test('own avatar adopts the server pose on the dead -> alive transition (respawn)', () => {
  const room = fakeRoom('me');
  const net = new OnlineSession(asRoom(room), emptyMap());
  room.state.players.set('me', me({ x: 1, y: 1 }));
  room.patch();
  expect(net.me).toMatchObject({ x: 1, y: 1 });
  room.state.players.set('me', me({ x: 2, y: 2, alive: false }));
  room.patch();
  expect(net.me).toMatchObject({ x: 2, y: 2 });
  room.state.players.set('me', me({ x: 30, y: -20, alive: true }));
  room.patch();
  expect(net.me).toMatchObject({ x: 30, y: -20 });
});

test('walking into a car is pushed out locally (prediction respects other cars)', () => {
  const room = fakeRoom('me');
  const net = new OnlineSession(asRoom(room), emptyMap());
  room.state.players.set('me', me({ x: 0, y: 0 }));
  room.state.cars.set('c1', { id: 'c1', x: 1, y: 0, angle: 0, speed: 0 });
  room.patch();
  net.update({ up: false, down: false, left: false, right: false, fire: false, aim: 0, use: 0, start: 0, take: 0 }, 1 / 60, 1000);
  expect(Math.hypot(net.me.x - 1, net.me.y)).toBeGreaterThanOrEqual(CAR_RADIUS + WALKER_RADIUS - 1e-6);
});

test('an unexpected drop reconnects with the token and resumes on the new room; a consented leave closes', async () => {
  const room = fakeRoom('me');
  const room2 = fakeRoom('me');
  const statuses: string[] = [];
  const tokens: string[] = [];
  const net = new OnlineSession(asRoom(room), emptyMap(), {
    reconnect: async (t) => { tokens.push(t); return asRoom(room2); },
    onStatus: (s) => statuses.push(s),
  });
  room.state.players.set('me', me({ x: 1, y: 1 }));
  room.patch();
  room.drop(1006);
  expect(net.reconnecting).toBe(true);
  expect(net.closed).toBe(false);
  await Promise.resolve();
  await Promise.resolve();
  expect(tokens).toEqual(['room:me']);
  // Connected, but its state has not arrived yet: still on the old room, still reconnecting.
  (room2.state as { players?: unknown }).players = undefined;
  room2.patch();
  expect(net.reconnecting).toBe(true);
  expect(net.room).toBe(room);
  room2.state.players = new Map([['me', me({ x: 5, y: 6 })]]);
  room2.patch();
  expect(net.reconnecting).toBe(false);
  expect(net.room).toBe(room2);
  expect(net.me).toMatchObject({ x: 5, y: 6 }); // resync: adopts the server pose after reconnecting
  net.update({ up: false, down: false, left: false, right: true, fire: false, aim: 0, use: 0, start: 0, take: 0 }, 1 / 60, 5000);
  expect(room2.sent.length).toBe(1);
  room2.drop(4000);
  expect(net.closed).toBe(true);
  expect(statuses).toEqual(['reconnecting', 'online', 'closed']);
});

test('a failed reconnection closes the session', async () => {
  const room = fakeRoom('me');
  const net = new OnlineSession(asRoom(room), emptyMap(), { reconnect: async () => { throw new Error('expired'); } });
  room.state.players.set('me', me({}));
  room.patch();
  room.drop(1006);
  await new Promise((r) => setTimeout(r, 0));
  expect(net.closed).toBe(true);
});
