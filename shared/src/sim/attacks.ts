import type { Attack, GameEvent, Player, TakeRefusal, TurfView, World } from '../types';
import { ATTACK_ABANDON_S, ATTACK_DEATH_PENALTY_S, ATTACK_HOLD_S, ATTACK_MAX_S, DEFENDER_RESPAWN_S } from '../constants';
import { zoneAt } from '../turf/blockIndex';
import { removePlayer } from './world';
import { addDefender } from './bots/population';

/** Float slack so 600 steps of 0.1 s reach ATTACK_HOLD_S. */
const EPS = 1e-9;

function refuse(p: Player, reason: TakeRefusal): GameEvent {
  return { type: 'takeRefused', playerId: p.id, reason };
}

/** A `take` press by human `p`: starts an attack on the block whose zone it stands in (the block or its curb), or says why not. */
function tryStart(w: World, t: TurfView, p: Player): GameEvent[] {
  if (!p.alive) return [refuse(p, 'dead')];
  const crew = t.crewOf.get(p.id);
  if (!crew) return [refuse(p, 'noCrew')];
  const blockId = zoneAt(t.blocks, p);
  if (blockId === null) return [refuse(p, 'notInBlock')];
  if (w.attacks.has(blockId)) return [refuse(p, 'blockBusy')];
  for (const a of w.attacks.values()) if (a.attackerCrew === crew) return [refuse(p, 'crewBusy')];
  if (!t.attackable(blockId, crew)) return [refuse(p, 'notAttackable')];
  const ownerId = t.owner.get(blockId) ?? '';
  const n = t.defenderCount(blockId);
  const r = t.defenderRespawnS?.(blockId) ?? DEFENDER_RESPAWN_S;
  const respawnS = Number.isFinite(r) && r > 0 ? r : DEFENDER_RESPAWN_S;
  const a: Attack = {
    blockId, attackerCrew: crew, ownerId, progress: 0, startedAt: w.time, lastAttackerInside: w.time, maxProgress: 0,
    defenders: Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0, respawnS, respawnT: respawnS,
  };
  w.attacks.set(blockId, a);
  t.underAttack.add(blockId);
  for (let i = 0; i < a.defenders; i++) addDefender(w, blockId, ownerId);
  return [{ type: 'attackStarted', blockId, attackerCrew: crew, ownerId }];
}

/** Removes the attack, clears underAttack and despawns its block's defenders. */
function endAttack(w: World, a: Attack): GameEvent[] {
  const events: GameEvent[] = [];
  w.attacks.delete(a.blockId);
  w.turf?.underAttack.delete(a.blockId);
  for (const p of [...w.players.values()]) if (p.defender?.blockId === a.blockId) events.push(...removePlayer(w, p.id));
  return events;
}

/** Ends the attack on `blockId` with reason 'cancelled' (ownership changed under it); [] when there is none. */
export function cancelAttack(w: World, blockId: number): GameEvent[] {
  const a = w.attacks.get(blockId);
  if (!a) return [];
  return [...endAttack(w, a), { type: 'attackFailed', blockId, attackerCrew: a.attackerCrew, reason: 'cancelled' }];
}

/**
 * Attackers = alive, not-away attacking-crew humans inside the block; defenders = alive, not-away owning-crew humans
 * inside it plus its alive bot defenders inside it. Nobody else counts. "Inside" = in the block's zone (zoneAt).
 */
function counts(w: World, t: TurfView, a: Attack): { att: number; def: number } {
  let att = 0;
  let def = 0;
  for (const p of w.players.values()) {
    if (!p.alive) continue;
    let side: 'att' | 'def' | null = null;
    if (p.defender) side = p.defender.blockId === a.blockId ? 'def' : null;
    else if (!p.bot && !p.away) {
      const crew = t.crewOf.get(p.id);
      side = crew === a.attackerCrew ? 'att' : crew !== undefined && crew === a.ownerId ? 'def' : null;
    }
    if (side === null || zoneAt(t.blocks, p) !== a.blockId) continue;
    if (side === 'att') att++;
    else def++;
  }
  return { att, def };
}

/** Prunes dead defender bodies whose respawn delay ran out; brings one back every `a.respawnS` s while short. */
function stepDefenders(w: World, a: Attack, dt: number): GameEvent[] {
  const events: GameEvent[] = [];
  let alive = 0;
  for (const p of [...w.players.values()]) {
    if (p.defender?.blockId !== a.blockId) continue;
    if (p.alive) alive++;
    else if (p.respawnT <= 0) events.push(...removePlayer(w, p.id));
  }
  if (alive >= a.defenders) {
    a.respawnT = a.respawnS;
    return events;
  }
  a.respawnT -= dt;
  if (a.respawnT <= EPS) {
    addDefender(w, a.blockId, a.ownerId);
    a.respawnT = a.respawnS;
  }
  return events;
}

/**
 * Takeovers. Handles this tick's `take` presses (humans only), then advances every attack: progress +dt while
 * attackers outnumber defenders, paused when equal, -dt when outnumbered, -ATTACK_DEATH_PENALTY_S per attacker
 * killed inside the block (from `tickEvents`, this tick's events so far). Wins at ATTACK_HOLD_S; fails when progress
 * is back at 0 after being > 0, after ATTACK_MAX_S, after ATTACK_ABANDON_S with no attacker inside, or when the
 * block's owner changed (cancelled). The sim never changes ownership: the server applies `attackWon`.
 */
export function stepAttacks(w: World, dt: number, tickEvents: readonly GameEvent[] = []): GameEvent[] {
  const t = w.turf;
  const events: GameEvent[] = [];
  for (const p of w.players.values()) {
    if (p.bot) continue;
    const inp = w.inputs.get(p.id);
    if (!inp || inp.take <= p.lastTake) continue;
    p.lastTake = inp.take; // several presses between two ticks count once
    if (t) events.push(...tryStart(w, t, p));
  }
  if (!t) return events;
  for (const a of [...w.attacks.values()]) {
    if (t.owner.get(a.blockId) !== a.ownerId) {
      events.push(...cancelAttack(w, a.blockId));
      continue;
    }
    for (const e of tickEvents) {
      if (e.type !== 'killed') continue;
      const v = w.players.get(e.victimId);
      if (v && !v.bot && t.crewOf.get(v.id) === a.attackerCrew && zoneAt(t.blocks, v) === a.blockId) {
        a.progress = Math.max(0, a.progress - ATTACK_DEATH_PENALTY_S);
      }
    }
    const { att, def } = counts(w, t, a);
    if (att > 0) a.lastAttackerInside = w.time;
    if (att > def) a.progress = Math.min(ATTACK_HOLD_S, a.progress + dt);
    else if (att < def) a.progress = Math.max(0, a.progress - dt);
    a.maxProgress = Math.max(a.maxProgress, a.progress);
    const end = (reason: 'zero' | 'timeout' | 'abandoned'): void => {
      events.push(...endAttack(w, a), { type: 'attackFailed', blockId: a.blockId, attackerCrew: a.attackerCrew, reason });
    };
    if (a.progress >= ATTACK_HOLD_S - EPS) {
      events.push(...endAttack(w, a), { type: 'attackWon', blockId: a.blockId, attackerCrew: a.attackerCrew, ownerId: a.ownerId });
    } else if (a.maxProgress > 0 && a.progress <= EPS) end('zero');
    else if (w.time - a.startedAt >= ATTACK_MAX_S - EPS) end('timeout');
    else if (w.time - a.lastAttackerInside >= ATTACK_ABANDON_S - EPS) end('abandoned');
    else events.push(...stepDefenders(w, a, dt));
  }
  return events;
}
