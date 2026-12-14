import type { Car, GameEvent, Player, PlayerInput, Vec, World } from '../types';
import { inputToCarControl, inputToMove, stepCar, stepWalker } from '../physics';
import { CAR_RADIUS, CRASH_MIN_SPEED, ENTER_RANGE, JACK_DAMAGE, WALKER_RADIUS } from '../constants';
import { findFreeSpot, isFreeCircle } from './spawn';
import { crashDamage, damageCar, damagePlayer } from './combat';

/** Distance from the car centre to where a pedestrian stands beside a door. */
const DOOR_OFFSET = CAR_RADIUS + WALKER_RADIUS + 0.3;

/** Where a pedestrian leaving `car` lands: driver door (left) if clear, else passenger side, else nearest free spot. */
export function exitSpot(w: World, car: Car): Vec {
  const side = (a: number): Vec => ({ x: car.x + Math.cos(a) * DOOR_OFFSET, y: car.y + Math.sin(a) * DOOR_OFFSET });
  const driver = side(car.angle - Math.PI / 2);
  if (isFreeCircle(w.map, driver, WALKER_RADIUS)) return driver;
  const passenger = side(car.angle + Math.PI / 2);
  if (isFreeCircle(w.map, passenger, WALKER_RADIUS)) return passenger;
  return findFreeSpot(w.map, driver, WALKER_RADIUS);
}

function enter(p: Player, car: Car): void {
  p.carId = car.id;
  car.driverId = p.id;
  p.x = car.x;
  p.y = car.y;
  p.angle = car.angle;
}

function exitCar(w: World, p: Player, car: Car): void {
  const s = exitSpot(w, car);
  car.driverId = null;
  car.speed = 0;
  p.carId = null;
  p.x = s.x;
  p.y = s.y;
}

/** Nearest enterable car within ENTER_RANGE, regardless of whether it changed hands this tick. */
function nearestCar(w: World, p: Player): Car | null {
  let best: Car | null = null;
  let bd = ENTER_RANGE;
  for (const c of w.cars.values()) {
    if (c.burning) continue;
    const d = Math.hypot(c.x - p.x, c.y - p.y);
    if (d <= bd) {
      bd = d;
      best = c;
    }
  }
  return best;
}

/**
 * Handles `use` presses (enter / jack / exit) and moves every alive player, in `players`
 * insertion order. A car that changed hands this tick cannot change hands again in the same
 * tick: a later press that targets it (or comes from a player jacked this tick) does nothing.
 * Presses made while dead are consumed without acting.
 */
export function stepVehicles(w: World, dt: number): GameEvent[] {
  const events: GameEvent[] = [];
  const locked = new Set<string>();
  const victims = new Set<string>();
  for (const p of w.players.values()) {
    const inp: PlayerInput | undefined = w.inputs.get(p.id);
    if (!inp) continue;
    // Consume the press even when dead, so it cannot fire after respawn.
    const pressed = inp.use > p.lastUse;
    p.lastUse = inp.use;
    if (!p.alive) continue;

    // A player jacked earlier this tick gets nothing else this tick.
    if (pressed && !victims.has(p.id)) {
      const current = p.carId === null ? undefined : w.cars.get(p.carId);
      if (current) {
        if (!locked.has(current.id)) {
          exitCar(w, p, current);
          locked.add(current.id);
          events.push({ type: 'exited', carId: current.id, playerId: p.id });
        }
      } else {
        p.carId = null;
        const car = nearestCar(w, p);
        // Contention: if the targeted car already changed hands this tick, this press does nothing.
        if (car && !locked.has(car.id)) {
          locked.add(car.id);
          const victim = car.driverId === null ? undefined : w.players.get(car.driverId);
          if (victim) {
            const s = exitSpot(w, car);
            victim.carId = null;
            victim.x = s.x;
            victim.y = s.y;
            victims.add(victim.id);
            events.push({ type: 'jacked', carId: car.id, by: p.id, victimId: victim.id });
            // The jack happens in any phase; the damage only while playing.
            if (w.phase === 'playing') events.push(...damagePlayer(w, victim.id, JACK_DAMAGE, p.id, 'fist'));
          } else if (car.ai) {
            car.ai = null;
            events.push({ type: 'jacked', carId: car.id, by: p.id, victimId: null });
          } else {
            events.push({ type: 'entered', carId: car.id, playerId: p.id });
          }
          enter(p, car);
        }
      }
    }

    const car = p.carId === null ? undefined : w.cars.get(p.carId);
    if (car) {
      const { crashedAt } = stepCar(car, inputToCarControl(inp), dt, w.map.collision);
      if (crashedAt >= CRASH_MIN_SPEED) {
        events.push({ type: 'crash', carId: car.id, x: car.x, y: car.y, speed: crashedAt });
        events.push(...damageCar(w, car, crashDamage(crashedAt)));
      }
      p.x = car.x;
      p.y = car.y;
      p.angle = car.angle;
    } else {
      p.carId = null;
      stepWalker(p, inputToMove(inp), dt, w.map.collision);
      p.angle = inp.aim;
    }
  }
  return events;
}
