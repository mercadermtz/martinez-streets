import type { GameEvent, World } from '../types';
import { PLAYER_HEALTH, START_AMMO } from '../constants';
import { layoutCars } from './layout';
import { chooseSpawn } from './spawn';
import { layoutPickups } from './combat';
import { newBotState } from './bots/brain';

/**
 * Test/tool helper (no longer called by the sim): everyone alive, healthy, on foot at a fresh spawn with $0, the starting pistol, no offer or package; drops
 * gone; cars back to the initial layout (incl. AI traffic).
 */
export function resetRound(w: World): void {
  // Everyone off the map first so chooseSpawn only sees the new positions.
  for (const p of w.players.values()) p.alive = false;
  for (const p of w.players.values()) {
    const s = chooseSpawn(w);
    p.x = s.x;
    p.y = s.y;
    p.angle = 0;
    p.alive = true;
    p.armor = false;
    p.health = PLAYER_HEALTH;
    p.respawnT = 0;
    p.spawnedAt = w.time;
    p.carId = null;
    p.cash = 0;
    p.hasPistol = true;
    p.ammo = START_AMMO;
    p.fireCooldown = 0;
    p.offer = null;
    p.carrying = null;
    if (p.bot) w.bots.set(p.id, newBotState(p));
  }
  w.drops.clear();
  w.runoverCooldowns.clear();
  w.cars.clear();
  layoutCars(w);
  layoutPickups(w);
}

/**
 * Open world: the world starts (and stays) 'playing'; nothing here changes the phase. Start presses are consumed (edge counters stay in sync) and ignored;
 * there is no timer, countdown or results screen.
 */
export function stepRound(w: World, _dt: number): GameEvent[] {
  for (const p of w.players.values()) {
    const inp = w.inputs.get(p.id);
    if (inp) p.lastStart = inp.start;
  }
  return [];
}
