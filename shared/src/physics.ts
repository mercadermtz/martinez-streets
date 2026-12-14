import type { PlayerInput, Vec } from './types';
import type { CollisionIndex } from './collision';
import { isInsideBoundary, resolveCircle } from './collision';
import {
  CAR_ACCEL,
  CAR_BOUNCE,
  CAR_BRAKE,
  CAR_DRAG,
  CAR_MAX_SPEED,
  CAR_RADIUS,
  CAR_REVERSE_SPEED,
  CAR_TURN_RATE,
  WALKER_RADIUS,
  WALK_SPEED,
} from './constants';

export type CarBody = { x: number; y: number; angle: number; speed: number };
export type WalkerBody = { x: number; y: number };

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Advances the car one step (mutates `b`). Returns the pre-impact speed on a crash, else 0. */
export function stepCar(
  b: CarBody,
  ctl: { throttle: number; steer: number },
  dt: number,
  ci: CollisionIndex,
): { crashedAt: number } {
  const throttle = clamp(ctl.throttle, -1, 1);
  const steer = clamp(ctl.steer, -1, 1);

  if (throttle > 0) {
    b.speed = Math.min(CAR_MAX_SPEED, b.speed + CAR_ACCEL * throttle * dt);
  } else if (throttle < 0) {
    // Braking while rolling forward, then reversing up to the reverse cap.
    const rate = b.speed > 0 ? CAR_BRAKE : CAR_ACCEL;
    b.speed = Math.max(-CAR_REVERSE_SPEED, b.speed + rate * throttle * dt);
  } else if (b.speed > 0) {
    b.speed = Math.max(0, b.speed - CAR_DRAG * dt);
  } else if (b.speed < 0) {
    b.speed = Math.min(0, b.speed + CAR_DRAG * dt);
  }

  b.angle += CAR_TURN_RATE * steer * clamp(Math.abs(b.speed) / 8, 0, 1) * Math.sign(b.speed) * dt;

  const px = b.x;
  const py = b.y;
  b.x += Math.cos(b.angle) * b.speed * dt;
  b.y += Math.sin(b.angle) * b.speed * dt;

  const r = resolveCircle(ci, b, CAR_RADIUS);
  let crashedAt = 0;
  if (r.hit) {
    crashedAt = Math.abs(b.speed);
    b.x = r.x;
    b.y = r.y;
    b.speed = -b.speed * CAR_BOUNCE;
  }
  if (!isInsideBoundary(ci, b)) {
    b.x = px;
    b.y = py;
    b.speed = 0;
  }
  return { crashedAt };
}

/** Moves a pedestrian; `move` is a direction (normalized if longer than 1). */
export function stepWalker(b: WalkerBody, move: Vec, dt: number, ci: CollisionIndex): void {
  const len = Math.hypot(move.x, move.y);
  if (len === 0) return;
  const k = len > 1 ? 1 / len : 1;
  const px = b.x;
  const py = b.y;
  b.x += move.x * k * WALK_SPEED * dt;
  b.y += move.y * k * WALK_SPEED * dt;
  const r = resolveCircle(ci, b, WALKER_RADIUS);
  b.x = r.x;
  b.y = r.y;
  if (!isInsideBoundary(ci, b)) {
    b.x = px;
    b.y = py;
  }
}

export function inputToCarControl(i: PlayerInput): { throttle: number; steer: number } {
  return {
    throttle: (i.up ? 1 : 0) - (i.down ? 1 : 0),
    steer: (i.right ? 1 : 0) - (i.left ? 1 : 0),
  };
}

export function inputToMove(i: PlayerInput): Vec {
  return { x: (i.right ? 1 : 0) - (i.left ? 1 : 0), y: (i.down ? 1 : 0) - (i.up ? 1 : 0) };
}
