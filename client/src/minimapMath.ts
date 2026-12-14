/** Pure minimap helpers (no Phaser), unit-tested in test/minimapMath.test.ts. */

export interface Pt { x: number; y: number }

/** Rotation (radians, clockwise on screen) that turns a world heading into "straight up". */
export function headingRotation(heading: number): number {
  return -Math.PI / 2 - heading;
}

/**
 * Writes into `out` the heading-up panel offset in pixels (x right, y down) of the world offset
 * (dx, dy) from the player (meters; x east, y south; heading 0 = east, clockwise positive).
 */
export function worldToMinimapInto(dx: number, dy: number, heading: number, scale: number, out: Pt): Pt {
  const t = headingRotation(heading);
  const c = Math.cos(t);
  const s = Math.sin(t);
  out.x = (dx * c - dy * s) * scale;
  out.y = (dx * s + dy * c) * scale;
  return out;
}

/** Allocating convenience wrapper around worldToMinimapInto. */
export function worldToMinimap(dx: number, dy: number, heading: number, scale: number): Pt {
  return worldToMinimapInto(dx, dy, heading, scale, { x: 0, y: 0 });
}

/** In place: pulls `p` onto the circle of radius `r` when outside, keeping direction. Returns true if clamped. */
export function clampToRadiusInPlace(p: Pt, r: number): boolean {
  const d = Math.hypot(p.x, p.y);
  if (d <= r) return false;
  const k = r / d;
  p.x *= k;
  p.y *= k;
  return true;
}

/** Allocating convenience wrapper around clampToRadiusInPlace. */
export function clampToRadius(x: number, y: number, r: number): { x: number; y: number; clamped: boolean } {
  const p = { x, y };
  const clamped = clampToRadiusInPlace(p, r);
  return { x: p.x, y: p.y, clamped };
}
