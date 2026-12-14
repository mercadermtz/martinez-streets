/** Phaser-free look of people on foot (Kenney sprites, ring colours, walk bob, camera zoom), unit-tested in test/walkerLook.test.ts. */
import { BOT_GANGS, CAR_MAX_SPEED } from '@mg/shared';
import { cssColour } from './curbMath';

export const BODY_KEYS = ['manBlue', 'manBrown', 'manOld', 'womanGreen', 'hitman', 'survivor'] as const;
export type BodyKey = (typeof BODY_KEYS)[number];
export type Pose = 'stand' | 'gun' | 'hold' | 'reload';
export const POSES: readonly Pose[] = ['stand', 'gun', 'hold', 'reload'];

/** Humans take these by id hash; the shirt keeps the pack's colours, identity is the ring. */
const HUMAN_BODIES: readonly BodyKey[] = ['manBlue', 'manBrown', 'womanGreen', 'manOld'];
/** Gang 0/1/2 (BOT_GANGS order) defenders. */
const GANG_BODIES: readonly BodyKey[] = ['hitman', 'survivor', 'manOld'];
const ROAMER_BODIES: readonly BodyKey[] = ['manBrown', 'womanGreen'];

/** Walk bob: one cycle per this many metres walked. */
export const BOB_STRIDE_M = 1.2;
const BOB_SCALE = 0.04;
const BOB_ANGLE = (5 * Math.PI) / 180;
export const ZOOM_ON_FOOT = 2;
export const ZOOM_STOPPED = 1;
export const ZOOM_MAX_SPEED = 0.7;

/** Stable small integer from an id: the same on every client (humans' body choice). */
export function idIndex(id: string): number {
  return hash(id);
}

function hash(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Same id and kind give the same body on every client; `idHash` (see idIndex) only matters for humans. */
export function bodyFor(id: string, kind: 'human' | 'roamer' | { gang: number }, idHash: number): BodyKey {
  if (kind === 'human') return HUMAN_BODIES[((idHash % 4) + 4) % 4]!;
  if (kind === 'roamer') return ROAMER_BODIES[hash(id) % ROAMER_BODIES.length]!;
  return GANG_BODIES[kind.gang] ?? 'hitman';
}

export function poseFor(p: { armed: boolean; punching: boolean; reloading: boolean }): Pose {
  if (p.punching) return 'hold';
  if (p.reloading) return 'reload';
  return p.armed ? 'gun' : 'stand';
}

/**
 * Ring colour: the bot gang's colour for its defenders, else the crew colour (humans, and defenders of a player crew's
 * block); null (no ring) for roaming bots and anyone without a crew. Grey was dropped: it collides with Los Grises.
 */
export function ringColour(p: { bot: boolean; gang: number | null; crewColour: number | null }): number | null {
  if (p.gang !== null) {
    const g = BOT_GANGS[p.gang];
    if (g) return cssColour(g.colour);
  }
  return p.crewColour;
}

/**
 * What a person is drawn as: humans take the body by id and their crew's colour; defenders of a bot gang's block take that
 * gang's body and colour; defenders of a player crew's block take a roamer body and the crew's colour; roaming bots
 * (and defenders of a block with no known owner) take a roamer body and no ring.
 */
export function lookKind(
  p: { bot: boolean; defBlock: number },
  owner: { gang: number | null; crewColour: number | null },
  ownCrewColour: number | null,
): { kind: 'human' | 'roamer' | { gang: number }; gang: number | null; crewColour: number | null } {
  if (!p.bot) return { kind: 'human', gang: null, crewColour: ownCrewColour };
  if (p.defBlock >= 0 && owner.gang !== null) return { kind: { gang: owner.gang }, gang: owner.gang, crewColour: null };
  if (p.defBlock >= 0) return { kind: 'roamer', gang: null, crewColour: owner.crewColour };
  return { kind: 'roamer', gang: null, crewColour: null };
}

/** Walk suggestion from distance walked: scale 1.00-1.04 (two steps per cycle), sway +-5 degrees; rest (1, 0) at every full stride. */
export function bob(distM: number): { scale: number; angle: number } {
  const ph = (2 * Math.PI * distM) / BOB_STRIDE_M;
  return { scale: 1 + BOB_SCALE * Math.abs(Math.sin(ph)), angle: BOB_ANGLE * Math.sin(ph) };
}

/** Camera zoom target: 2 on foot; in a car 1.0 easing to 0.7 at top speed (`speed` in m/s, either sign). */
export function zoomTarget(onFoot: boolean, speed: number): number {
  if (onFoot) return ZOOM_ON_FOOT;
  const f = Math.min(1, Math.abs(speed) / CAR_MAX_SPEED);
  return ZOOM_STOPPED + (ZOOM_MAX_SPEED - ZOOM_STOPPED) * f;
}
