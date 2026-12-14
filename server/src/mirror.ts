import type { Car, Drop, Player, World } from '@mg/shared';
import type { MapSchema, Schema } from '@colyseus/schema';
import { AttackS, CarS, CityState, DropS, PickupS, PlayerS } from './schema';

/** Positions go over the wire rounded to 0.05 m. */
const q = (v: number): number => Math.round(v * 20) / 20;

/** Assigns only changed values, so unchanged fields never enter the patch. */
function set<T extends Schema, K extends keyof T>(s: T, key: K, value: T[K]): void {
  if (s[key] !== value) s[key] = value;
}

/** Adds, updates and removes entries of `target` so its keys match `source`. */
function syncMap<W, S extends Schema>(
  source: Map<string, W>,
  target: MapSchema<S>,
  make: () => S,
  write: (w: W, s: S, id: string) => void,
): void {
  for (const id of Array.from(target.keys())) if (!source.has(id)) target.delete(id);
  for (const [id, w] of source) {
    let s = target.get(id);
    const fresh = !s;
    if (!s) s = make();
    write(w, s, id);
    if (fresh) target.set(id, s);
  }
}

function writePlayer(p: Player, s: PlayerS, acks: ReadonlyMap<string, number>, crewOf: ReadonlyMap<string, string> | undefined): void {
  set(s, 'id', p.id);
  set(s, 'name', p.name);
  set(s, 'x', q(p.x));
  set(s, 'y', q(p.y));
  set(s, 'angle', p.angle);
  set(s, 'health', p.health);
  set(s, 'alive', p.alive);
  set(s, 'respawnT', p.respawnT);
  set(s, 'carId', p.carId ?? '');
  set(s, 'cash', p.cash);
  set(s, 'armor', p.armor);
  set(s, 'hasPistol', p.hasPistol);
  set(s, 'ammo', p.ammo);
  set(s, 'ackSeq', acks.get(p.id) ?? 0);
  set(s, 'bot', p.bot);
  set(s, 'defBlock', p.defender?.blockId ?? -1);
  set(s, 'crewId', crewOf?.get(p.id) ?? '');
  const o = p.offer;
  set(s, 'hasOffer', o !== null);
  set(s, 'offerPickupX', o ? q(o.pickup.x) : 0);
  set(s, 'offerPickupY', o ? q(o.pickup.y) : 0);
  set(s, 'offerPickupName', o ? o.pickup.name : '');
  set(s, 'offerDropX', o ? q(o.dropoff.x) : 0);
  set(s, 'offerDropY', o ? q(o.dropoff.y) : 0);
  set(s, 'offerDropName', o ? o.dropoff.name : '');
  set(s, 'offerPayout', o ? o.payout : 0);
  set(s, 'offerTimeLimit', o ? o.timeLimit : 0);
  const c = p.carrying;
  set(s, 'carrying', c !== null);
  set(s, 'carryDropX', c ? q(c.dropoff.x) : 0);
  set(s, 'carryDropY', c ? q(c.dropoff.y) : 0);
  set(s, 'carryDropName', c ? c.dropoff.name : '');
  set(s, 'carryPayout', c ? c.payout : 0);
  set(s, 'carryDeadline', c ? c.deadline : 0);
}

function writeDrop(d: Drop, s: DropS): void {
  set(s, 'id', d.id);
  set(s, 'x', q(d.x));
  set(s, 'y', q(d.y));
  set(s, 'dropX', q(d.pkg.dropoff.x));
  set(s, 'dropY', q(d.pkg.dropoff.y));
  set(s, 'dropName', d.pkg.dropoff.name);
  set(s, 'payout', d.pkg.payout);
  set(s, 'deadline', d.pkg.deadline);
}

function writeCar(c: Car, s: CarS): void {
  set(s, 'id', c.id);
  set(s, 'x', q(c.x));
  set(s, 'y', q(c.y));
  set(s, 'angle', c.angle);
  set(s, 'speed', c.speed);
  set(s, 'health', c.health);
  set(s, 'driverId', c.driverId ?? '');
  set(s, 'ai', c.ai !== null);
  set(s, 'burning', c.burning);
  set(s, 'burnT', c.burnT);
}

/**
 * Makes `s` match `w`. Called after every sim tick and on join/leave. `acks` holds, per player, the
 * seq of the latest input applied (it lives in the room, not the World).
 */
export function mirrorWorld(w: World, s: CityState, acks: ReadonlyMap<string, number> = new Map()): void {
  set(s, 'phase', w.phase);
  set(s, 'phaseT', w.phaseT);
  set(s, 'time', w.time);
  syncMap(w.players, s.players, () => new PlayerS(), (p, ps) => writePlayer(p, ps, acks, w.turf?.crewOf));
  syncMap(w.cars, s.cars, () => new CarS(), writeCar);
  syncMap(w.drops, s.drops, () => new DropS(), writeDrop);
  syncMap(w.pickups, s.pickups, () => new PickupS(), (k, ps) => {
    set(ps, 'id', k.id);
    set(ps, 'x', q(k.x));
    set(ps, 'y', q(k.y));
    set(ps, 'available', w.time >= k.availableAt);
  });
  for (const k of Array.from(s.attacks.keys())) if (!w.attacks.has(Number(k))) s.attacks.delete(k);
  for (const a of w.attacks.values()) {
    const k = String(a.blockId);
    let as = s.attacks.get(k);
    const fresh = !as;
    if (!as) as = new AttackS();
    set(as, 'attackerCrew', a.attackerCrew);
    set(as, 'ownerId', a.ownerId);
    set(as, 'progress', Math.round(a.progress * 10) / 10);
    if (fresh) s.attacks.set(k, as);
  }
}
