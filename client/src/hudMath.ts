/** Pure HUD helpers (no Phaser), unit-tested in test/hudMath.test.ts. */

/** Whole seconds -> "mm:ss" (negative clamps to 00:00; fractional seconds round up so 0:00 means over). */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds - 1e-9));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export interface EdgeArrow {
  /** Screen position of the arrow tip anchor, inside the viewport inset by `margin`. */
  x: number;
  y: number;
  /** Direction towards the target, radians (0 = east, clockwise on screen). */
  angle: number;
}

/**
 * Where to draw a screen-edge arrow for a target at screen offset (dx, dy) from the viewport
 * centre. Returns null when the target is on screen (inside the viewport inset by `margin`).
 */
export function edgeArrow(dx: number, dy: number, width: number, height: number, margin: number): EdgeArrow | null {
  const hw = width / 2 - margin;
  const hh = height / 2 - margin;
  if (Math.abs(dx) <= hw && Math.abs(dy) <= hh) return null;
  const k = Math.min(dx === 0 ? Infinity : hw / Math.abs(dx), dy === 0 ? Infinity : hh / Math.abs(dy));
  return { x: width / 2 + dx * k, y: height / 2 + dy * k, angle: Math.atan2(dy, dx) };
}
