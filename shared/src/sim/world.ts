import type { GameEvent, Player, PlayerInput, Vec, World } from '../types';
import type { GameMap } from '../gameMap';
import { makeRng } from '../rng';
import { MAX_DT, PLAYER_HEALTH, START_AMMO } from '../constants';
import { chooseSpawn } from './spawn';
import { layoutCars, newId } from './layout';
import { deliveryPlaces, dropPackage, stepDeliveries } from './deliveries';
import { stepRound } from './round';
import { layoutPickups, stepCombat, stepRespawns } from './combat';

export { newId };
import { stepVehicles } from './vehicles';
import { stepTraffic } from './traffic';
import { botInput } from './bots/brain';
import { stepAttacks } from './attacks';

export function createWorld(map: GameMap, seed: number): World {
  const w: World = {
    time: 0,
    phase: 'playing', // open world: never leaves 'playing'
    phaseT: 0,
    turf: null,
    map,
    rng: makeRng(seed),
    nextId: 1,
    players: new Map(),
    cars: new Map(),
    drops: new Map(),
    pickups: new Map(),
    inputs: new Map(),
    runoverCooldowns: new Map(),
    trafficRefillT: 0,
    bots: new Map(),
    attacks: new Map(),
    lastEvents: [],
  };
  layoutCars(w);
  layoutPickups(w);
  deliveryPlaces(map); // reachability flood fill once per map, at world creation
  return w;
}

/** Adds an on-foot player at `at`, else at a spawn point. An existing id is returned unchanged. */
export function addPlayer(w: World, id: string, name: string, at?: Vec): Player {
  const existing = w.players.get(id);
  if (existing) return existing;
  const s = at ?? chooseSpawn(w, id);
  const p: Player = {
    id,
    name,
    x: s.x,
    y: s.y,
    angle: 0,
    health: PLAYER_HEALTH,
    alive: true,
    respawnT: 0,
    carId: null,
    cash: 0, // joining mid-round ('playing') starts at $0 too
    armor: false,
    hasPistol: true,
    ammo: START_AMMO,
    fireCooldown: 0,
    offer: null,
    carrying: null,
    lastUse: 0,
    lastStart: 0,
    lastTake: 0,
    bot: false,
    away: false,
    spawnedAt: w.time,
  };
  w.players.set(id, p);
  return p;
}

/** Removes a player. A car they drove stays put, empty and stopped; a carried package drops on the ground. */
export function removePlayer(w: World, id: string): GameEvent[] {
  const events: GameEvent[] = [];
  const p = w.players.get(id);
  if (!p) return events;
  events.push(...dropPackage(w, id));
  const car = p.carId === null ? undefined : w.cars.get(p.carId);
  if (car && car.driverId === id) {
    car.driverId = null;
    car.speed = 0;
    events.push({ type: 'exited', carId: car.id, playerId: id });
  }
  w.players.delete(id);
  w.inputs.delete(id);
  w.bots.delete(id);
  return events;
}

/**
 * Records this tick's effective inputs in `w.inputs`. Unknown ids are ignored. A player's first
 * input only adopts its press counters (no phantom press on reconnect); a missing input keeps the
 * previous counters and aim with every button up.
 */
function applyInputs(w: World, inputs: Map<string, PlayerInput>): void {
  for (const p of w.players.values()) {
    const got = inputs.get(p.id);
    const prev = w.inputs.get(p.id);
    if (got) {
      if (!prev) {
        p.lastUse = got.use;
        p.lastStart = got.start;
        p.lastTake = got.take;
      }
      w.inputs.set(p.id, { ...got });
    } else if (prev) {
      w.inputs.set(p.id, { up: false, down: false, left: false, right: false, fire: false, aim: prev.aim, use: prev.use, start: prev.start, take: prev.take });
    }
  }
}

export function stepWorld(w: World, inputs: Map<string, PlayerInput>, dt: number): GameEvent[] {
  const d = Number.isFinite(dt) ? Math.min(MAX_DT, Math.max(0, dt)) : 0;
  w.time += d;
  let all = inputs;
  for (const p of w.players.values()) {
    if (!p.bot) continue;
    if (all === inputs) all = new Map(inputs);
    all.set(p.id, botInput(w, p.id, d));
  }
  applyInputs(w, all);
  const events: GameEvent[] = [];
  // Order: stepRound, stepVehicles, stepCombat,
  // stepDeliveries, stepTraffic, stepRespawns, stepAttacks (reads this tick's kills).
  events.push(...stepRound(w, d));
  events.push(...stepVehicles(w, d));
  events.push(...stepCombat(w, d));
  events.push(...stepDeliveries(w, d));
  stepTraffic(w, d);
  events.push(...stepRespawns(w, d));
  events.push(...stepAttacks(w, d, events));
  w.lastEvents = events;
  return events;
}
