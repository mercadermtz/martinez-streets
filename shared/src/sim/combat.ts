import type { Car, GameEvent, Player, Vec, World } from '../types';
import { resolveCircle, segmentHitsBuilding } from '../collision';
import { nodePos, randomNode } from '../roadGraph';
import {
  BURN_SECONDS, CAR_BRAKE, CAR_CRASH_DAMAGE_PER_MPS, CAR_RADIUS, CRASH_MIN_SPEED, EXPLOSION_DAMAGE, EXPLOSION_RADIUS, FIST_COOLDOWN, FIST_DAMAGE,
  FIST_RANGE, PICKUP_RADIUS, PICKUP_RESPAWN_SECONDS, PISTOL_AMMO_PER_PICKUP, PISTOL_COOLDOWN, PISTOL_DAMAGE,
  PISTOL_HIT_RADIUS_WALKER, PISTOL_PICKUP_COUNT, PISTOL_RANGE, ARMOR_HEALTH, PLAYER_HEALTH, RESPAWN_SECONDS, RUNOVER_COOLDOWN, RUNOVER_DAMAGE_PER_MPS,
  RUNOVER_MIN_SPEED, START_AMMO, WALKER_RADIUS,
} from '../constants';
import { newId } from './layout';
import { dropPackage } from './deliveries';
import { chooseSpawn } from './spawn';
import { exitSpot } from './vehicles';
import { inMissionArea } from './missionArea';

type Cause = 'fist' | 'pistol' | 'runover' | 'explosion';

/** A player's max health: the base plus the vest. */
export function maxHealthOf(p: Pick<Player, 'armor'>): number {
  return PLAYER_HEALTH + (p.armor ? ARMOR_HEALTH : 0);
}

/**
 * Damages a player. The single death path: at health <= 0 (once) the player is dead, ejected from
 * their car (car stays, stopped), drops any carried package and loses their offer. Does not check
 * the phase; callers that must not hurt outside `playing` check it themselves.
 */
export function damagePlayer(w: World, victimId: string, amount: number, killerId: string | null, cause: Cause): GameEvent[] {
  const p = w.players.get(victimId);
  if (!p || !p.alive) return [];
  p.health = Math.max(0, p.health - amount);
  const hit: GameEvent[] = amount > 0 ? [{ type: 'hit', victimId, attackerId: killerId, x: p.x, y: p.y, cause }] : [];
  if (p.health > 0) return hit;
  p.alive = false;
  p.armor = false; // the vest is lost with the life
  p.respawnT = RESPAWN_SECONDS;
  const car = p.carId === null ? undefined : w.cars.get(p.carId);
  if (car && car.driverId === p.id) {
    const s = exitSpot(w, car);
    car.driverId = null;
    car.speed = 0;
    p.x = s.x;
    p.y = s.y;
  }
  p.carId = null;
  p.offer = null;
  return [...hit, { type: 'killed', victimId, killerId, cause }, ...dropPackage(w, victimId)];
}

/** Damages a car; at health <= 0 it starts burning, the driver is forced out and it stops. */
export function damageCar(w: World, car: Car, amount: number): GameEvent[] {
  if (w.phase !== 'playing' || car.burning || amount <= 0) return [];
  car.health = Math.max(0, car.health - amount);
  if (car.health > 0) return [];
  car.burning = true;
  car.burnT = BURN_SECONDS;
  car.speed = 0;
  const events: GameEvent[] = [{ type: 'carBurning', carId: car.id, x: car.x, y: car.y }];
  const driver = car.driverId === null ? undefined : w.players.get(car.driverId);
  if (driver) {
    const s = exitSpot(w, car);
    driver.carId = null;
    driver.x = s.x;
    driver.y = s.y;
    events.push({ type: 'exited', carId: car.id, playerId: driver.id });
  }
  car.driverId = null;
  return events;
}

/** Crash into a wall at `speed` m/s (only counts from CRASH_MIN_SPEED up, checked by the caller). */
export function crashDamage(speed: number): number {
  return CAR_CRASH_DAMAGE_PER_MPS * speed;
}

/** Pistol pickups at random road nodes inside the mission area (any node if none qualifies). Replaces any existing. */
export function layoutPickups(w: World): void {
  w.pickups.clear();
  const g = w.map.graph;
  const inArea = (id: number): boolean => inMissionArea(w, nodePos(g, id));
  const used = new Set<number>();
  for (let i = 0; i < PISTOL_PICKUP_COUNT; i++) {
    let node = -1;
    for (let tries = 0; tries < 8 && node < 0; tries++) {
      let c: number;
      try {
        c = randomNode(g, w.rng, inArea);
      } catch {
        c = randomNode(g, w.rng);
      }
      if (!used.has(c) || tries === 7) node = c;
    }
    used.add(node);
    const at = nodePos(g, node);
    const id = newId(w, 'k');
    w.pickups.set(id, { id, x: at.x, y: at.y, availableAt: 0 });
  }
}

/** Distance along the unit ray (o, d) to a circle, or null when it misses or lies beyond `maxT`. */
function rayCircle(o: Vec, d: Vec, c: Vec, r: number, maxT: number): number | null {
  const mx = c.x - o.x;
  const my = c.y - o.y;
  const t = mx * d.x + my * d.y;
  const perp2 = mx * mx + my * my - t * t;
  if (perp2 > r * r) return null;
  const hit = Math.max(0, t - Math.sqrt(r * r - perp2));
  if (t < 0 && Math.hypot(mx, my) > r) return null;
  return hit <= maxT ? hit : null;
}

function shoot(w: World, p: Player, aim: number, events: GameEvent[]): void {
  const dir = { x: Math.cos(aim), y: Math.sin(aim) };
  const from = { x: p.x, y: p.y };
  const end = { x: from.x + dir.x * PISTOL_RANGE, y: from.y + dir.y * PISTOL_RANGE };
  const wall = segmentHitsBuilding(w.map.collision, from, end);
  const maxT = wall ? Math.hypot(wall.x - from.x, wall.y - from.y) : PISTOL_RANGE;
  let best: Player | null = null;
  let bt = Infinity;
  for (const o of w.players.values()) {
    if (o.id === p.id || !o.alive) continue;
    const t = rayCircle(from, dir, o, o.carId !== null ? CAR_RADIUS : PISTOL_HIT_RADIUS_WALKER, maxT);
    if (t !== null && t < bt) {
      bt = t;
      best = o;
    }
  }
  const reach = best ? bt : maxT;
  const to = best || wall ? { x: from.x + dir.x * reach, y: from.y + dir.y * reach } : end;
  p.ammo -= 1;
  p.fireCooldown = PISTOL_COOLDOWN;
  events.push({ type: 'shot', shooterId: p.id, from, to });
  if (best) events.push(...damagePlayer(w, best.id, PISTOL_DAMAGE, p.id, 'pistol'));
}

function punch(w: World, p: Player, aim: number, events: GameEvent[]): void {
  p.fireCooldown = FIST_COOLDOWN;
  let best: Player | null = null;
  let bd = Infinity;
  for (const o of w.players.values()) {
    if (o.id === p.id || !o.alive || o.carId !== null) continue;
    const d = Math.hypot(o.x - p.x, o.y - p.y);
    if (d > FIST_RANGE || d >= bd) continue;
    if (d > 1e-6) {
      let da = Math.atan2(o.y - p.y, o.x - p.x) - aim;
      da = Math.atan2(Math.sin(da), Math.cos(da));
      if (Math.abs(da) > Math.PI / 4) continue;
    }
    bd = d;
    best = o;
  }
  events.push({ type: 'punch', attackerId: p.id, victimId: best ? best.id : null });
  if (best) events.push(...damagePlayer(w, best.id, FIST_DAMAGE, p.id, 'fist'));
}

function stepRunOvers(w: World, events: GameEvent[]): void {
  const cool = w.runoverCooldowns;
  for (const [k, until] of cool) if (until <= w.time) cool.delete(k);
  for (const car of w.cars.values()) {
    for (const p of w.players.values()) {
      if (!p.alive || p.carId !== null) continue;
      const reach = CAR_RADIUS + WALKER_RADIUS;
      let dx = p.x - car.x;
      let dy = p.y - car.y;
      if (Math.abs(dx) >= reach || Math.abs(dy) >= reach) continue;
      const d = Math.hypot(dx, dy);
      if (d >= reach) continue;
      const speed = Math.abs(car.speed);
      const key = `${car.id}:${p.id}`;
      if (speed >= RUNOVER_MIN_SPEED && w.time >= (cool.get(key) ?? 0)) {
        cool.set(key, w.time + RUNOVER_COOLDOWN);
        events.push(...damagePlayer(w, p.id, RUNOVER_DAMAGE_PER_MPS * speed, car.driverId, 'runover'));
      }
      // Pushed out of the car circle (also after a hit that was on cooldown or too slow to hurt).
      if (d < 1e-6) {
        dx = Math.cos(car.angle);
        dy = Math.sin(car.angle);
      } else {
        dx /= d;
        dy /= d;
      }
      const out = resolveCircle(w.map.collision, { x: car.x + dx * (reach + 0.01), y: car.y + dy * (reach + 0.01) }, WALKER_RADIUS);
      p.x = out.x;
      p.y = out.y;
    }
  }
}

function stepCarCollisions(w: World, events: GameEvent[]): void {
  const cars = [...w.cars.values()];
  for (let i = 0; i < cars.length; i++) {
    for (let j = i + 1; j < cars.length; j++) {
      const a = cars[i]!;
      const b = cars[j]!;
      if (a.ai !== null && b.ai !== null) continue; // AI cars ghost through each other
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      const min = 2 * CAR_RADIUS;
      if (Math.abs(dx) >= min || Math.abs(dy) >= min) continue;
      const d = Math.hypot(dx, dy);
      if (d >= min) continue;
      if (d < 1e-6) {
        dx = 1;
        dy = 0;
      } else {
        dx /= d;
        dy /= d;
      }
      const push = (min - d) / 2;
      a.x -= dx * push;
      a.y -= dy * push;
      b.x += dx * push;
      b.y += dy * push;
      const rvx = Math.cos(a.angle) * a.speed - Math.cos(b.angle) * b.speed;
      const rvy = Math.sin(a.angle) * a.speed - Math.sin(b.angle) * b.speed;
      const closing = Math.hypot(rvx, rvy);
      const sa = a.speed;
      a.speed = b.speed * 0.5;
      b.speed = sa * 0.5;
      if (closing >= CRASH_MIN_SPEED) {
        events.push({ type: 'crash', carId: a.id, x: a.x, y: a.y, speed: closing });
        events.push({ type: 'crash', carId: b.id, x: b.x, y: b.y, speed: closing });
        events.push(...damageCar(w, a, crashDamage(closing)));
        events.push(...damageCar(w, b, crashDamage(closing)));
      }
    }
  }
}

function stepBurning(w: World, dt: number, events: GameEvent[]): void {
  for (const car of [...w.cars.values()]) {
    if (!car.burning) continue;
    car.speed = 0;
    car.burnT -= dt;
    if (car.burnT > 0) continue;
    w.cars.delete(car.id);
    events.push({ type: 'carExploded', carId: car.id, x: car.x, y: car.y });
    for (const p of w.players.values()) {
      if (p.alive && Math.hypot(p.x - car.x, p.y - car.y) <= EXPLOSION_RADIUS) {
        events.push(...damagePlayer(w, p.id, EXPLOSION_DAMAGE, null, 'explosion'));
      }
    }
  }
}

/** Shooting, punching, pistol pickups, run-overs, car-car collisions and burning cars. Only while `playing`. */
export function stepCombat(w: World, dt: number): GameEvent[] {
  const events: GameEvent[] = [];
  if (w.phase !== 'playing') return events;

  for (const p of w.players.values()) p.fireCooldown = Math.max(0, p.fireCooldown - dt);

  for (const p of w.players.values()) {
    if (!p.alive || p.carId !== null) continue;
    const inp = w.inputs.get(p.id);
    if (inp?.fire && p.fireCooldown <= 0) {
      if (p.hasPistol && p.ammo > 0) shoot(w, p, inp.aim, events);
      else punch(w, p, inp.aim, events);
    }
  }

  for (const p of w.players.values()) {
    if (!p.alive || p.carId !== null) continue;
    for (const k of w.pickups.values()) {
      if (w.time < k.availableAt || Math.hypot(p.x - k.x, p.y - k.y) > PICKUP_RADIUS) continue;
      p.hasPistol = true;
      p.ammo += PISTOL_AMMO_PER_PICKUP;
      k.availableAt = w.time + PICKUP_RESPAWN_SECONDS;
    }
  }

  // Undriven non-AI cars (parked, wrecked, abandoned) shed any speed a bump gave them.
  for (const c of w.cars.values()) {
    if (c.ai === null && c.driverId === null && c.speed !== 0) {
      const m = Math.max(0, Math.abs(c.speed) - CAR_BRAKE * dt);
      c.speed = Math.sign(c.speed) * m;
    }
  }
  stepRunOvers(w, events);
  stepCarCollisions(w, events);
  stepBurning(w, dt, events);
  return events;
}

/** Counts down dead players; at zero they come back at a fresh spawn, healthy, unarmed, cash kept. */
export function stepRespawns(w: World, dt: number): GameEvent[] {
  for (const p of w.players.values()) {
    if (p.alive) continue;
    p.respawnT = Math.max(0, p.respawnT - dt);
    if (p.respawnT > 0 || p.defender) continue; // a dead defender's body is removed by stepAttacks, never respawned here
    const s = chooseSpawn(w, p.id); // p is still dead, so it does not count as "another player"
    p.x = s.x;
    p.y = s.y;
    p.alive = true;
    p.armor = false;
    p.health = PLAYER_HEALTH;
    p.hasPistol = true;
    p.ammo = START_AMMO;
    p.fireCooldown = 0;
    p.carId = null;
    p.spawnedAt = w.time;
    p.offer = null; // a new offer arrives on the next delivery tick
  }
  return [];
}
